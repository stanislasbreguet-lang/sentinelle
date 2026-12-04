import fs from 'node:fs'
import path from 'node:path'
import { has, run } from '../exec.ts'
import { atLeast, isStable, majorBehind, pinnedVersion, pool } from '../versions.ts'
import type { CheckContext, CheckResult, EolCandidate, Fix, Item } from '../types.ts'

// Composer: vulnerable packages (composer audit on the lockfile), direct requirements
// a major version behind (Packagist), and end-of-life candidates (PHP, Laravel, Symfony…).
// Nothing is installed and no script or plugin runs.

const files = ['composer.json', 'composer.lock']

/** The fields read from composer.lock. */
interface ComposerLock {
  packages?: { name: string; version: string }[]
  'packages-dev'?: { name: string; version: string }[]
}

/** The fields read from composer.json. */
interface ComposerJson {
  require?: Record<string, string>
  'require-dev'?: Record<string, string>
  config?: { platform?: { php?: string } }
}

/** The fields read from `composer audit --format=json`. */
interface ComposerAuditJson {
  advisories?: Record<string, Record<string, {
    severity?: string | null
    title: string
    link?: string
    advisoryId?: string
    cve?: string | null
  }> | null>
}

/** One advisory composer audit reports. */
export interface AuditFinding {
  pkg: string
  severity: string
  title: string
  url: string | null | undefined
}

export function applies(ctx: CheckContext): boolean {
  return Boolean(ctx.files['composer.json'] && ctx.files['composer.lock'])
}

const lockPackages = (lock: ComposerLock) => [...(lock.packages ?? []), ...(lock['packages-dev'] ?? [])]

export function audit(dir: string, minSeverity: string): AuditFinding[] {
  const r = run('composer', ['audit', '--locked', '--format=json', '--no-interaction', '--no-plugins'], { cwd: dir })
  let data: ComposerAuditJson
  try {
    data = JSON.parse(r.stdout)
  } catch {
    throw new Error(`composer audit returned no JSON: ${r.stderr.slice(0, 300)}`)
  }
  const out: AuditFinding[] = []
  for (const [pkg, list] of Object.entries(data.advisories ?? {})) {
    for (const a of Object.values(list ?? {})) {
      if (!atLeast(a.severity, minSeverity)) continue
      out.push({ pkg, severity: a.severity ?? 'unknown', title: a.title, url: a.link || a.advisoryId || a.cve })
    }
  }
  return out
}

function directRequirements(composerJson: ComposerJson, lock: ComposerLock): { name: string; version: string }[] {
  const versions = new Map(lockPackages(lock).map((p) => [p.name.toLowerCase(), p.version]))
  return Object.keys({ ...(composerJson.require ?? {}), ...(composerJson['require-dev'] ?? {}) })
    .filter((n) => n.includes('/'))
    .map((name) => ({ name, version: versions.get(name.toLowerCase()) }))
    .filter((d) => d.version) as { name: string; version: string }[]
}

async function latestVersion(name: string, fetchImpl: typeof fetch): Promise<string | null> {
  const res = await fetchImpl(`https://repo.packagist.org/p2/${name}.json`, { signal: AbortSignal.timeout(15_000) })
  if (res.status === 404) return null // private package: nothing to compare
  if (!res.ok) throw new Error(`packagist ${res.status}`)
  const list = ((await res.json()) as { packages?: Record<string, { version: string }[]> }).packages?.[name] ?? []
  return list.map((p) => p.version).find(isStable) ?? null
}

export async function check(ctx: CheckContext): Promise<CheckResult> {
  if (!has('composer')) {
    ctx.warn('composer is not installed: Composer checks skipped')
    return { items: [], eol: [] }
  }
  const opts = ctx.config.checks.composer
  const dir = path.join(ctx.tmp, 'composer')
  fs.mkdirSync(dir, { recursive: true })
  // applies() made sure both files are there.
  for (const f of files) fs.writeFileSync(path.join(dir, f), ctx.files[f]!)
  const composerJson: ComposerJson = JSON.parse(ctx.files['composer.json']!)
  const lock: ComposerLock = JSON.parse(ctx.files['composer.lock']!)
  const items: Item[] = []

  for (const a of audit(dir, opts.minSeverity)) {
    items.push({ key: `audit:${a.pkg}:${a.url}`, section: 'audit', text: ctx.t('audit.item', a) })
  }

  const direct = directRequirements(composerJson, lock)
  let partial = false
  if (opts.majors) {
    const latest = await pool(direct, 8, (d) => latestVersion(d.name, ctx.fetch).catch(() => { partial = true; return null }))
    direct.forEach((d, i) => {
      if (latest[i] && majorBehind(d.version, latest[i])) {
        const line = latest[i].replace(/^v/, '').split('.')
        items.push({
          key: `major:${d.name}@${line[0] === '0' ? line.slice(0, 2).join('.') : line[0]}`,
          section: 'major',
          text: ctx.t('major.item', { pkg: d.name, current: d.version, latest: latest[i] }),
        })
      }
    })
  }

  const eol: EolCandidate[] = direct.map((d) => ({ purl: `pkg:composer/${d.name}`, version: d.version }))
  // What runs: the platform PHP when declared, else require.php when it pins a version.
  const php = [composerJson.config?.platform?.php, composerJson.require?.php].map(pinnedVersion).find(Boolean)
  if (php) eol.push({ product: 'php', version: php })

  return { items, eol, partial, fix: opts.fixPullRequest ? () => fix(ctx, dir) : null }
}

/** composer update of the vulnerable packages, lockfile only. */
function fix(ctx: CheckContext, dir: string): Fix | null {
  const found = audit(dir, 'info')
  const vulnerable = [...new Set(found.map((a) => a.pkg))]
  if (!vulnerable.length) return null
  const fixDir = path.join(ctx.tmp, 'composer-fix')
  fs.cpSync(dir, fixDir, { recursive: true })
  run('composer', ['update', ...vulnerable, '--with-all-dependencies', '--no-install', '--no-scripts', '--no-plugins', '--no-interaction'], { cwd: fixDir, timeout: 300_000 })
  const after = fs.readFileSync(path.join(fixDir, 'composer.lock'), 'utf8')
  if (after === ctx.files['composer.lock']) return null
  const left = new Set(audit(fixDir, 'info').map((a) => a.url))
  const solved = found.filter((a) => !left.has(a.url))
  if (!solved.length) return null
  const v = (l: string) => lockPackages(JSON.parse(l)).map((p) => `${p.name}@${p.version}`)
  const old = new Set(v(ctx.files['composer.lock']!))
  return {
    how: '`composer update <vulnerable packages> --with-all-dependencies --no-install`',
    files: { 'composer.lock': after },
    solved: [...new Map(solved.map((s) => [s.url, `- ${s.title}, ${s.url}`])).values()],
    changed: v(after).filter((x) => !old.has(x)).sort().map((x) => `- ${x}`),
  }
}
