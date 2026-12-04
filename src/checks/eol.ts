import fs from 'node:fs'
import path from 'node:path'
import { parts } from '../versions.ts'
import type { CheckContext, CheckResult, EolCandidate, Item } from '../types.ts'

// End of life, from endoflife.date: products are matched to the project's dependencies
// by package URL (pkg:npm/next -> nextjs, pkg:composer/laravel/framework -> laravel),
// plus runtimes (Node from engines or .nvmrc, PHP from composer.json) and the project's
// own "stack" list in the config. Reported: cycles past their end of life, and cycles
// ending within `warnDays`.

const API = 'https://endoflife.date/api/v1'
const DAY = 864e5

/** A release cycle on endoflife.date, the fields read. */
export interface EolRelease {
  name: string
  isEol?: boolean
  eolFrom?: string | null
}

/** A product on endoflife.date, the fields read. */
interface EolProduct {
  label?: string
  releases?: EolRelease[]
  links?: { html?: string }
}

/** The full product list, the fields read. */
interface EolProductsFull {
  result?: { name: string; identifiers?: { type: string; id: string }[] }[]
}

/** purl -> product name, from the full product list, cached for a day. */
async function purlIndex(cacheDir: string, fetchImpl: typeof fetch): Promise<Record<string, string>> {
  const file = path.join(cacheDir, 'eol-products.json')
  let data: Record<string, string>
  if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs < DAY) {
    data = JSON.parse(fs.readFileSync(file, 'utf8'))
  } else {
    const res = await fetchImpl(`${API}/products/full/`, { signal: AbortSignal.timeout(60_000) })
    if (!res.ok) throw new Error(`endoflife.date: ${res.status}`)
    const full = (await res.json()) as EolProductsFull
    data = {}
    for (const p of full.result ?? []) {
      for (const id of p.identifiers ?? []) if (id.type === 'purl') data[id.id.split('?')[0].toLowerCase()] = p.name
    }
    fs.mkdirSync(cacheDir, { recursive: true })
    fs.writeFileSync(file, JSON.stringify(data))
  }
  return data
}

/** The release cycle a version belongs to: the longest release name that prefixes it. */
export function matchCycle(releases: EolRelease[], version: unknown): EolRelease | null {
  const given = String(version).replace(/^[^\d]*/, '')
  const v = parts(given)
  if (!v) return null
  // A version only matches cycles it is precise enough for: "8" says nothing about 8.0 vs 8.4.
  const precision = given.split('.').filter(Boolean).length
  let best: EolRelease | null = null
  for (const r of releases) {
    const n = String(r.name).split('.').map(Number)
    if (n.some(Number.isNaN) || n.length > precision) continue
    if (n.every((x, i) => x === v[i]) && (!best || n.length > String(best.name).split('.').length)) best = r
  }
  return best
}

/** 'eol', 'ending' or null. */
export function status(release: EolRelease | null, warnDays: number, now: number = Date.now()): 'eol' | 'ending' | null {
  if (!release) return null
  if (release.isEol) return 'eol'
  if (release.eolFrom && new Date(release.eolFrom).getTime() - now < warnDays * DAY) return 'ending'
  return null
}

export async function check(ctx: CheckContext, candidates: EolCandidate[]): Promise<CheckResult> {
  const opts = ctx.config.checks.eol
  const index = await purlIndex(path.join(ctx.stateDir, 'cache'), ctx.fetch)
  const wanted = new Map<string, { product: string; version: string }>()
  const add = (product: string | undefined, version: string) => {
    if (product && version && !wanted.has(`${product}@${version}`)) wanted.set(`${product}@${version}`, { product, version })
  }
  for (const c of candidates) add(c.product ?? index[c.purl?.toLowerCase() as string], c.version)
  for (const s of ctx.project.stack ?? []) add(s.product, s.version)

  const products = new Map<string, EolProduct | null>()
  const items: Item[] = []
  let partial = false
  for (const { product, version } of wanted.values()) {
    if (!products.has(product)) {
      const res = await ctx.fetch(`${API}/products/${product}/`, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
      if (!res?.ok && res?.status !== 404) partial = true
      products.set(product, res?.ok ? ((await res.json()) as { result: EolProduct }).result : null)
    }
    const info = products.get(product)
    if (!info) continue
    const release = matchCycle(info.releases ?? [], version)
    const s = status(release, opts.warnDays)
    if (!s) continue
    // A status means a release was found.
    const vars = { label: info.label ?? product, cycle: release!.name, date: release!.eolFrom ?? '' }
    items.push({
      key: `eol:${product}@${release!.name}:${s}`,
      section: 'eol',
      text: ctx.t(release!.eolFrom ? `eol.${s}` : 'eol.eolNoDate', vars) + (info.links?.html ? ` (${info.links.html})` : ''),
    })
  }
  return { items: [...new Map(items.map((i) => [i.key, i])).values()], partial }
}
