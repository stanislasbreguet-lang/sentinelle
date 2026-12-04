import { readLockfile } from './lockfiles.ts'
import { eolCandidates, majorItems } from './npm.ts'
import { atLeast, satisfies } from '../versions.ts'
import type { CheckContext, CheckResult, Item } from '../types.ts'
import type { Lockfile, Pkg } from './lockfiles.ts'

// pnpm, yarn and bun projects: the same checks as npm (vulnerable production packages, direct
// dependencies a major behind, end-of-life candidates), from the lockfile alone. The
// advisories come from the npm registry, the source npm audit itself uses; the tool does not
// need to be installed. It runs as the "npm" check, with the same keys: a project that changes
// package manager is not alerted again. No fix pull request: fixing without installing is
// only clean with npm, so each item says how to fix it with the project's tool.

const ADVISORIES = 'https://registry.npmjs.org/-/npm/v1/security/advisories/bulk'
const CHUNK = 500 // package names per request

/** One advisory of the bulk endpoint, the fields read. */
interface Advisory {
  severity: string
  title: string
  url: string
  vulnerable_versions?: string
}

/** A lockfile sentinelle reads for this project, when it has no package-lock.json. */
export function applies(ctx: CheckContext): boolean {
  const f = ctx.files
  return Boolean(f['package.json'] && !f['package-lock.json'] && (f['pnpm-lock.yaml'] || f['yarn.lock'] || f['bun.lock']))
}

async function advisories(packages: Pkg[], fetchImpl: typeof fetch): Promise<Record<string, Advisory[]>> {
  const byName: Record<string, string[]> = {}
  for (const p of packages) (byName[p.name] ??= []).push(p.version)
  const names = Object.keys(byName)
  const out: Record<string, Advisory[]> = {}
  for (let i = 0; i < names.length; i += CHUNK) {
    const body = Object.fromEntries(names.slice(i, i + CHUNK).map((n) => [n, byName[n]]))
    const res = await fetchImpl(ADVISORIES, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    })
    if (!res.ok) throw new Error(`npm advisories ${res.status}`)
    Object.assign(out, await res.json())
  }
  return out
}

/** How to fix one vulnerable package with the project's own tool. */
function howToFix(lock: Lockfile, files: Record<string, string | null>, pkg: string): string {
  if (lock.manager === 'pnpm') return 'pnpm audit --fix'
  if (lock.manager === 'bun') return `overrides: { "${pkg}": "<fixed version>" } in package.json, then bun install`
  return /^__metadata:/m.test(files['yarn.lock'] ?? '')
    ? `yarn up -R ${pkg}`
    : `resolutions: { "${pkg}": "<fixed version>" } in package.json, then yarn install`
}

export async function check(ctx: CheckContext): Promise<CheckResult> {
  const opts = ctx.config.checks.npm
  // applies() made sure there is a lockfile readLockfile knows.
  const lock = readLockfile(ctx.files, { read: ctx.read, list: ctx.list })!
  if (lock.partial) ctx.warn(`${lock.manager}: a workspace package.json could not be read; all its dependencies were checked`)
  const items: Item[] = []

  const found = await advisories(lock.packages, ctx.fetch)
  for (const p of lock.packages) {
    for (const a of found[p.name] ?? []) {
      if (!atLeast(a.severity, opts.minSeverity) || !satisfies(p.version, a.vulnerable_versions)) continue
      const key = `audit:${p.name}:${a.url}`
      if (items.some((i) => i.key === key)) continue
      items.push({
        key,
        section: 'audit',
        text: ctx.t('audit.item', { pkg: p.name, severity: a.severity, title: a.title, url: a.url }) + ctx.t('audit.howto', { how: howToFix(lock, ctx.files, p.name) }),
      })
    }
  }

  let partial = false
  if (opts.majors) {
    const m = await majorItems(ctx, lock.direct)
    items.push(...m.items)
    partial = m.partial
  }
  return { items, eol: eolCandidates(lock.direct), partial, fix: null }
}
