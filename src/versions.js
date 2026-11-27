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
