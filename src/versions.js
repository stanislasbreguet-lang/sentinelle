// Version helpers shared by the npm and composer checks.

/** "v1.4.2" -> [1, 4, 2]; ignores pre-release suffixes. */
export function parts(v) {
  const m = String(v ?? '').replace(/^v/, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
  return m ? m.slice(1).map((x) => Number(x ?? 0)) : null
}

/** The breaking line: 1.4.2 -> "1", 0.45.2 -> "0.45" (in 0.x the minor breaks). */
export function major(v) {
  const p = parts(v)
  if (!p) return null
  return p[0] === 0 ? `0.${p[1]}` : String(p[0])
}

export function compare(a, b) {
  const x = parts(a), y = parts(b)
  if (!x || !y) return 0
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

/** True when `latest` is on a newer breaking line than `current`. */
export function majorBehind(current, latest) {
  const a = major(current), b = major(latest)
  return Boolean(a && b && a !== b && compare(latest, current) > 0)
}

export const isStable = (v) => /^v?\d+(\.\d+)*$/.test(String(v))

const SEVERITY = ['info', 'low', 'moderate', 'medium', 'high', 'critical']
const rank = (s) => {
  const i = SEVERITY.indexOf(String(s ?? '').toLowerCase())
  return i === 3 ? 2 : i // medium == moderate
}
/** Unknown severity counts as reportable: better a false alarm than a silent hole. */
export const atLeast = (severity, min) => (severity ? rank(severity) >= rank(min) : true)

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function pool(items, limit, fn) {
  const out = new Array(items.length)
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
export function pinnedVersion(v) {
  const s = String(v ?? '').trim()
  if (!s || /[<>|]|\s-\s/.test(s)) return null
  const m = s.replace(/^[=^~v]+/, '').match(/^(\d+(?:\.\d+){0,2})(?:\.[x*])?$/)
  return m ? m[1] : null
}

/** Full comparison, pre-releases included: 1.0.0-beta < 1.0.0. */
function compareFull(a, b) {
  const c = compare(a, b)
  if (c) return c
  const pre = (v) => String(v).replace(/^v/, '').split('+')[0].split('-').slice(1).join('-')
  const x = pre(a), y = pre(b)
  if (x === y) return 0
  if (!x) return 1
  if (!y) return -1
  return x < y ? -1 : 1
}

/**
 * Whether `version` is in `range`, for the ranges advisories use: comparators joined by spaces
 * (">=2.0.0 <2.6.9", ">= 2.0.0 < 2.6.9"), alternatives with "||", "=x", a bare version, "*",
 * and "a - b". An unreadable range counts as matching: better a false alarm than a silent hole.
 */
export function satisfies(version, range) {
  const r = String(range ?? '').trim()
  if (!r || r === '*') return true
  return r.split('||').some((set) => {
    const s = set.trim().replace(/(<=|>=|<|>|=)\s+/g, '$1')
    const hyphen = s.match(/^(\S+)\s+-\s+(\S+)$/)
    const comparators = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : s.split(/\s+/)
    return comparators.every((c) => {
      const m = c.match(/^(<=|>=|<|>|=)?v?(\d[\w.+-]*)$/)
      if (!m) return c === '*' || c === ''
      const d = compareFull(version, m[2])
      return { '<': d < 0, '<=': d <= 0, '>': d > 0, '>=': d >= 0, '=': d === 0 }[m[1] ?? '=']
    })
  })
}
