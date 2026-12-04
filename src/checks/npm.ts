import fs from 'node:fs'
import path from 'node:path'
import { run } from '../exec.ts'
import { atLeast, majorBehind, pinnedVersion, pool } from '../versions.ts'
import type { CheckContext, CheckResult, EolCandidate, Fix, Item } from '../types.ts'
import type { Pkg } from './lockfiles.ts'

// npm: vulnerable production dependencies (npm audit, lockfile only), direct dependencies
// a major version behind, and end-of-life candidates. Nothing is installed, no script runs.

const files = ['package.json', 'package-lock.json']

/** The fields read from package-lock.json. */
interface PackageLock {
  packages?: Record<string, { version?: string }>
}

/** The fields read from a package.json. */
interface Manifest {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
}

/** The fields read from `npm audit --json`. */
interface NpmAuditJson {
  error?: { summary?: string; code?: string }
  vulnerabilities?: Record<string, {
    severity: string
    /** An advisory, or the name of the vulnerable package it comes through. */
    via?: (string | { title: string; url: string })[]
    fixAvailable?: boolean | { isSemVerMajor?: boolean }
  }>
}

/** One advisory npm audit reports. */
export interface AuditFinding {
  pkg: string
  severity: string
  title: string
  url: string
  fixable: boolean
}

export function applies(ctx: CheckContext): boolean {
  return Boolean(ctx.files['package.json'] && ctx.files['package-lock.json'])
}

/**
 * The lockfile a project uses that sentinelle cannot read, or null: only bun's old binary
 * bun.lockb (bun 1.2 and later write the text bun.lock).
 */
export function unsupportedLockfile(files: Record<string, string | null | undefined>): string | null {
  if (!files['package.json'] || files['package-lock.json'] || files['pnpm-lock.yaml'] || files['yarn.lock'] || files['bun.lock']) return null
  return files['bun.lockb'] ? 'bun.lockb' : null
}

/** The Node version that runs: the pinned .nvmrc / .node-version first, engines only when it pins a version. */
export function nodeRuntime(files: Record<string, string | null | undefined>): EolCandidate | null {
  let engines: unknown
  try {
    engines = JSON.parse(files['package.json'] ?? '{}').engines?.node
  } catch { /* unreadable package.json: no engines */ }
  const node = [files['.nvmrc'], files['.node-version'], engines].map(pinnedVersion).find(Boolean)
  return node ? { product: 'nodejs', version: node } : null
}

/** Folders of the npm workspaces, as the lockfile lists them ("packages/a"). */
export function workspaceDirs(lock: PackageLock): string[] {
  // A file: link outside the project ("../shared") is not a workspace, and must never be written outside the work folder.
  return Object.keys(lock.packages ?? {}).filter((k) => k && !k.startsWith('node_modules/') && !k.includes('/node_modules/') && !k.startsWith('/') && !k.split('/').includes('..'))
}

export function audit(dir: string, minSeverity: string): AuditFinding[] {
  const r = run('npm', ['audit', '--omit=dev', '--package-lock-only', '--json'], { cwd: dir })
  if (r.code === null) throw new Error('npm is not installed')
  let data: NpmAuditJson
  try {
    data = JSON.parse(r.stdout)
  } catch {
    throw new Error(`npm audit returned no JSON: ${r.stderr.slice(0, 300)}`)
  }
  // An unreachable registry still prints JSON, with an error instead of results.
  if (data.error) throw new Error(`npm audit: ${data.error.summary || data.error.code || 'failed'}`)
  const out: AuditFinding[] = []
  for (const [pkg, v] of Object.entries(data.vulnerabilities ?? {})) {
    if (!atLeast(v.severity, minSeverity)) continue
    for (const via of v.via ?? []) {
      if (typeof via !== 'object') continue
      out.push({ pkg, severity: v.severity, title: via.title, url: via.url, fixable: v.fixAvailable === true || Boolean(v.fixAvailable && !v.fixAvailable.isSemVerMajor) })
    }
  }
  return out
}

/** Direct dependencies of the root and of each workspace ({ '': pkgJson, 'packages/a': … }), with their locked version. */
function directDependencies(manifests: Record<string, Manifest>, lock: PackageLock): Pkg[] {
  const out = new Map<string, Pkg>()
  for (const [dir, pkg] of Object.entries(manifests)) {
    for (const name of Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) })) {
      const version = (dir && lock.packages?.[`${dir}/node_modules/${name}`]?.version) || lock.packages?.[`node_modules/${name}`]?.version
      if (version && !out.has(`${name}@${version}`)) out.set(`${name}@${version}`, { name, version })
    }
  }
  return [...out.values()]
}

/** Direct dependencies ({ name, version }) on an older breaking line than the registry's latest. */
export async function majorItems(ctx: CheckContext, direct: Pkg[]): Promise<{ items: Item[]; partial: boolean }> {
  let partial = false
  const items: Item[] = []
  const latest = await pool(direct, 8, (d) => latestVersion(d.name, ctx.fetch).catch(() => { partial = true; return null }))
  direct.forEach((d, i) => {
    if (latest[i] && majorBehind(d.version, latest[i])) {
      items.push({
        key: `major:${d.name}@${latest[i].split('.')[0] === '0' ? latest[i].split('.').slice(0, 2).join('.') : latest[i].split('.')[0]}`,
        section: 'major',
        text: ctx.t('major.item', { pkg: d.name, current: d.version, latest: latest[i] }),
      })
    }
  })
  return { items, partial }
}

/** The end-of-life candidates of direct dependencies, as endoflife.date identifies them. */
export const eolCandidates = (direct: Pkg[]): EolCandidate[] => direct.map((d) => ({ purl: `pkg:npm/${d.name.replace('@', '%40')}`, version: d.version }))

async function latestVersion(name: string, fetchImpl: typeof fetch): Promise<string | null> {
  const res = await fetchImpl(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (res.status === 404) return null // private or unpublished package: nothing to compare
  if (!res.ok) throw new Error(`registry ${res.status}`)
  return ((await res.json()) as { version?: string }).version ?? null
}

export async function check(ctx: CheckContext): Promise<CheckResult> {
  const opts = ctx.config.checks.npm
  const dir = path.join(ctx.tmp, 'npm')
  fs.mkdirSync(dir, { recursive: true })
  // applies() made sure both files are there.
  for (const f of files) fs.writeFileSync(path.join(dir, f), ctx.files[f]!)
  const pkgJson: Manifest = JSON.parse(ctx.files['package.json']!)
  const lock: PackageLock = JSON.parse(ctx.files['package-lock.json']!)
  const items: Item[] = []
  let partial = false

  // npm workspaces: npm audit only sees a workspace's dependencies with its package.json next to the lockfile.
  const manifests: Record<string, Manifest> = { '': pkgJson }
  for (const ws of workspaceDirs(lock)) {
    const raw = ctx.read(`${ws}/package.json`)
    if (raw === null) { partial = true; continue }
    fs.mkdirSync(path.join(dir, ws), { recursive: true })
    fs.writeFileSync(path.join(dir, ws, 'package.json'), raw)
    try { manifests[ws] = JSON.parse(raw) } catch { partial = true }
  }
  if (partial) ctx.warn('npm: a workspace package.json could not be read; no fix pull request this time')

  for (const a of audit(dir, opts.minSeverity)) {
    items.push({
      key: `audit:${a.pkg}:${a.url}`,
      section: 'audit',
      text: ctx.t('audit.item', a) + (a.fixable ? ctx.t('audit.fixable') : ''),
    })
  }

  const direct = directDependencies(manifests, lock)
  const canFix = !partial
  if (opts.majors) {
    const m = await majorItems(ctx, direct)
    items.push(...m.items)
    partial ||= m.partial
  }

  const eol = eolCandidates(direct)
  return { items, eol, partial, fix: opts.fixPullRequest && canFix ? () => fix(ctx, dir) : null }
}

/** npm audit fix on the lockfile only, in a copy. Returns the changed files and what they solve. */
function fix(ctx: CheckContext, dir: string): Fix | null {
  const fixDir = path.join(ctx.tmp, 'npm-fix')
  fs.cpSync(dir, fixDir, { recursive: true })
  run('npm', ['audit', 'fix', '--omit=dev', '--package-lock-only', '--ignore-scripts'], { cwd: fixDir })
  const changed: Record<string, string> = {}
  for (const f of files) {
    const after = fs.readFileSync(path.join(fixDir, f), 'utf8')
    if (after !== ctx.files[f]) changed[f] = after
  }
  if (!Object.keys(changed).length) return null
  const after = new Set(audit(fixDir, 'info').map((a) => a.url))
  const solved = audit(dir, 'info').filter((a) => !after.has(a.url))
  if (!solved.length) return null
  const versions = (l: string) => Object.entries((JSON.parse(l) as PackageLock).packages ?? {}).filter(([k]) => k.includes('node_modules/')).map(([k, v]) => `${k.replace(/^.*node_modules\//, '')}@${v.version}`)
  const old = new Set(versions(ctx.files['package-lock.json']!))
  const bumped = [...new Set(versions(changed['package-lock.json'] ?? ctx.files['package-lock.json']!).filter((x) => !old.has(x)))]
  return {
    how: '`npm audit fix --omit=dev --package-lock-only`',
    files: changed,
    solved: [...new Map(solved.map((s) => [s.url, `- ${s.title}, ${s.url}`])).values()],
    changed: bumped.sort().map((x) => `- ${x}`),
  }
}
