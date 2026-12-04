// Version helpers shared by the npm and composer checks.

/** "v1.4.2" -> [1, 4, 2]; ignores pre-release suffixes. */
export function parts(v: unknown): number[] | null {
  const m = String(v ?? '').replace(/^v/, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
  return m ? m.slice(1).map((x) => Number(x ?? 0)) : null
}

/** The breaking line: 1.4.2 -> "1", 0.45.2 -> "0.45" (in 0.x the minor breaks). */
export function major(v: unknown): string | null {
  const p = parts(v)
  if (!p) return null
  return p[0] === 0 ? `0.${p[1]}` : String(p[0])
}

export function compare(a: unknown, b: unknown): number {
  const x = parts(a), y = parts(b)
  if (!x || !y) return 0
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

/** True when `latest` is on a newer breaking line than `current`. */
export function majorBehind(current: unknown, latest: unknown): boolean {
  const a = major(current), b = major(latest)
  return Boolean(a && b && a !== b && compare(latest, current) > 0)
}

export const isStable = (v: unknown): boolean => /^v?\d+(\.\d+)*$/.test(String(v))

const SEVERITY = ['info', 'low', 'moderate', 'medium', 'high', 'critical']
const rank = (s: unknown): number => {
  const i = SEVERITY.indexOf(String(s ?? '').toLowerCase())
  return i === 3 ? 2 : i // medium == moderate
}
/** Unknown severity counts as reportable: better a false alarm than a silent hole. */
export const atLeast = (severity: unknown, min: string): boolean => (severity ? rank(severity) >= rank(min) : true)

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i], i)
      }
    }),
  )
  return out
}

/**
 * The version a constraint pins, for end-of-life lookups: "^24", "~8.2", "24.x", "8.2.*",
 * "v22.1.0", "lts/iron"-free numbers. Open ranges (">=18", "18 || 20") say nothing about
 * what runs: null.
 */
export function pinnedVersion(v: unknown): string | null {
  const s = String(v ?? '').trim()
  if (!s || /[<>|]|\s-\s/.test(s)) return null
  const m = s.replace(/^[=^~v]+/, '').match(/^(\d+(?:\.\d+){0,2})(?:\.[x*])?$/)
  return m ? m[1] : null
}

/** Full comparison, pre-releases included: 1.0.0-beta.5 < 1.0.0-beta.10 < 1.0.0. */
function compareFull(a: string, b: string): number {
  const c = compare(a, b)
  if (c) return c
  const pre = (v: string) => String(v).replace(/^v/, '').split('+')[0].split('-').slice(1).join('-')
  const x = pre(a), y = pre(b)
  if (x === y) return 0
  if (!x) return 1
  if (!y) return -1
  // Identifier by identifier, numbers by value and before words (semver).
  const xs = x.split('.'), ys = y.split('.')
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    if (xs[i] === undefined) return -1
    if (ys[i] === undefined) return 1
    const nx = /^\d+$/.test(xs[i]), ny = /^\d+$/.test(ys[i])
    if (nx && ny && Number(xs[i]) !== Number(ys[i])) return Number(xs[i]) - Number(ys[i])
    if (nx !== ny) return nx ? -1 : 1
    if (xs[i] !== ys[i]) return xs[i] < ys[i] ? -1 : 1
  }
  return 0
}

/** "^1.2.3", "~1.2.3", "1.2.x", "1.x", "1" as plain comparators; null when not one of those. */
function expand(c: string): string[] | null {
  const m = c.match(/^([\^~]?)v?(\d+|[xX*])(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?(-[\w.]+)?$/)
  if (!m) return null
  const [, op, M, mi, pa, pre = ''] = m
  const wild = (p: string | undefined) => p === undefined || /^[xX*]$/.test(p)
  if (wild(M)) return []
  const ma = Number(M)
  if (op === '^') {
    const n = [ma, wild(mi) ? 0 : Number(mi), wild(pa) ? 0 : Number(pa)]
    const upper = n[0] > 0 || wild(mi) ? `${n[0] + 1}.0.0` : n[1] > 0 || wild(pa) ? `0.${n[1] + 1}.0` : `0.0.${n[2] + 1}`
    return [`>=${n.join('.')}${pre}`, `<${upper}-0`]
  }
  if (op === '~' || wild(mi) || wild(pa)) {
    if (wild(mi)) return [`>=${ma}.0.0`, `<${ma + 1}.0.0-0`]
    return [`>=${ma}.${mi}.${wild(pa) ? 0 : pa}${pre}`, `<${ma}.${Number(mi) + 1}.0-0`]
  }
  return null
}

/**
 * Whether `version` is in `range`, for the ranges advisories use: comparators joined by spaces
 * (">=2.0.0 <2.6.9", ">= 2.0.0 < 2.6.9"), alternatives with "||", "=x", a bare version, "*",
 * x-ranges, "^" and "~", and "a - b". An unreadable range counts as matching: better a false
 * alarm than a silent hole.
 */
export function satisfies(version: string, range: unknown): boolean {
  const r = String(range ?? '').trim()
  if (!r || r === '*') return true
  return r.split('||').some((set) => {
    const s = set.trim().replace(/(<=|>=|<|>|=)\s+/g, '$1')
    const hyphen = s.match(/^(\S+)\s+-\s+(\S+)$/)
    const comparators = (hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : s.split(/\s+/)).flatMap((c) => expand(c) ?? [c])
    return comparators.every((c) => {
      if (c === '' || c === '*') return true
      const m = c.match(/^(<=|>=|<|>|=)?v?(\d+\.\d+\.\d+[\w.+-]*)$/)
      if (!m) return true // unreadable: counts as matching
      const d = compareFull(version, m[2])
      return { '<': d < 0, '<=': d <= 0, '>': d > 0, '>=': d >= 0, '=': d === 0 }[(m[1] ?? '=') as '<' | '<=' | '>' | '>=' | '=']
    })
  })
}
