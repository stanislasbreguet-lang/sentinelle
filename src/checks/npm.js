import fs from 'node:fs'
import path from 'node:path'
import { run } from '../exec.js'
import { atLeast, majorBehind, pinnedVersion, pool } from '../versions.js'

// npm: vulnerable production dependencies (npm audit, lockfile only), direct dependencies
// a major version behind, and end-of-life candidates. Nothing is installed, no script runs.

export const files = ['package.json', 'package-lock.json']

export function applies(ctx) {
  return Boolean(ctx.files['package.json'] && ctx.files['package-lock.json'])
}

export function audit(dir, minSeverity) {
  const r = run('npm', ['audit', '--omit=dev', '--package-lock-only', '--json'], { cwd: dir })
  if (r.code === null) throw new Error('npm is not installed')
  let data
  try {
    data = JSON.parse(r.stdout)
  } catch {
    throw new Error(`npm audit returned no JSON: ${r.stderr.slice(0, 300)}`)
  }
  // An unreachable registry still prints JSON, with an error instead of results.
  if (data.error) throw new Error(`npm audit: ${data.error.summary || data.error.code || 'failed'}`)
  const out = []
  for (const [pkg, v] of Object.entries(data.vulnerabilities ?? {})) {
    if (!atLeast(v.severity, minSeverity)) continue
    for (const via of v.via ?? []) {
      if (typeof via !== 'object') continue
      out.push({ pkg, severity: v.severity, title: via.title, url: via.url, fixable: Boolean(v.fixAvailable) })
    }
  }
  return out
}

export function directDependencies(pkgJson, lock) {
  const names = Object.keys({ ...(pkgJson.dependencies ?? {}), ...(pkgJson.devDependencies ?? {}) })
  return names
    .map((name) => ({ name, version: lock.packages?.[`node_modules/${name}`]?.version }))
    .filter((d) => d.version)
}

async function latestVersion(name, fetchImpl) {
  const res = await fetchImpl(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (res.status === 404) return null // private or unpublished package: nothing to compare
  if (!res.ok) throw new Error(`registry ${res.status}`)
  return (await res.json()).version ?? null
}

export async function check(ctx) {
  const opts = ctx.config.checks.npm
  const dir = path.join(ctx.tmp, 'npm')
  fs.mkdirSync(dir, { recursive: true })
  for (const f of files) fs.writeFileSync(path.join(dir, f), ctx.files[f])
  const pkgJson = JSON.parse(ctx.files['package.json'])
  const lock = JSON.parse(ctx.files['package-lock.json'])
  const items = []

  for (const a of audit(dir, opts.minSeverity)) {
    items.push({
      key: `audit:${a.pkg}:${a.url}`,
      section: 'audit',
      text: ctx.t('audit.item', a) + (a.fixable ? ctx.t('audit.fixable') : ''),
    })
  }

  const direct = directDependencies(pkgJson, lock)
  let partial = false
  if (opts.majors) {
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
  }

  const eol = direct.map((d) => ({ purl: `pkg:npm/${d.name.replace('@', '%40')}`, version: d.version }))
  // What runs: the pinned .nvmrc / .node-version first, engines only when it pins a version.
  const node = [ctx.files['.nvmrc'], ctx.files['.node-version'], pkgJson.engines?.node].map(pinnedVersion).find(Boolean)
  if (node) eol.push({ product: 'nodejs', version: node })

  return { items, eol, partial, fix: opts.fixPullRequest ? () => fix(ctx, dir) : null }
}

/** npm audit fix on the lockfile only, in a copy. Returns the changed files and what they solve. */
function fix(ctx, dir) {
  const fixDir = path.join(ctx.tmp, 'npm-fix')
  fs.cpSync(dir, fixDir, { recursive: true })
  run('npm', ['audit', 'fix', '--omit=dev', '--package-lock-only', '--ignore-scripts'], { cwd: fixDir })
  const changed = {}
  for (const f of files) {
    const after = fs.readFileSync(path.join(fixDir, f), 'utf8')
    if (after !== ctx.files[f]) changed[f] = after
  }
  if (!Object.keys(changed).length) return null
  const before = new Set(audit(dir, 'info').map((a) => a.url))
  const after = new Set(audit(fixDir, 'info').map((a) => a.url))
  const solved = audit(dir, 'info').filter((a) => !after.has(a.url) && before.has(a.url))
  if (!solved.length) return null
  const versions = (l) => Object.entries(JSON.parse(l).packages ?? {}).filter(([k]) => k).map(([k, v]) => `${k.replace(/^.*node_modules\//, '')}@${v.version}`)
  const old = new Set(versions(ctx.files['package-lock.json']))
  const bumped = [...new Set(versions(changed['package-lock.json'] ?? ctx.files['package-lock.json']).filter((x) => !old.has(x)))]
  return {
    how: '`npm audit fix --omit=dev --package-lock-only`',
    files: changed,
    solved: [...new Map(solved.map((s) => [s.url, `- ${s.title}, ${s.url}`])).values()],
    changed: bumped.sort().map((x) => `- ${x}`),
  }
}
