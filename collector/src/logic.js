// Pure logic of the collector: cleaning a report and grouping occurrences of one bug.
// Nothing personal is kept: no IP, no cookie, no URL query string.

// perProject: distinct errors kept; browserShare of them at most may come from browsers, so
// spoofed browser reports cannot crowd out server errors (which need the write token).
export const LIMITS = { body: 8192, message: 300, stack: 2000, page: 200, release: 40, perProject: 500, browserShare: 400 }
const TYPES = ['error', 'rejection', 'server']

/**
 * A cleaned report, as stored and alerted on.
 * @typedef {object} Report
 * @property {string} type 'error' or 'rejection' (browser), 'server'
 * @property {string} message
 * @property {string} stack
 * @property {string} page path only, or ''
 * @property {string} release
 */

/**
 * What to do with a never-seen error, given what the project holds ({ n, browser }).
 * A full share evicts the least recently seen browser error rather than refusing, but only one
 * not seen for EVICT_AFTER (already fetched by `sentinelle run`): forged browser reports can
 * neither lock real errors out for good nor push out one nobody has seen yet. Server errors are never evicted.
 */
export const EVICT_AFTER = 24 * 3600e3

/**
 * @param {{ n: number, browser: number }} held errors the project holds, browser ones among them
 * @param {string} type type of the new error
 * @returns {'insert' | 'evict-browser' | 'refuse'}
 */
export function admission({ n, browser }, type) {
  const fits = n < LIMITS.perProject && (type === 'server' || browser < LIMITS.browserShare)
  if (fits) return 'insert'
  return browser > 0 ? 'evict-browser' : 'refuse'
}

// Errors that do not come from the app: browser extensions, opaque third-party scripts, known noise.
const NOISE = [/^Script error\.?$/i, /ResizeObserver loop/i, /(chrome|moz|safari(-web)?)-extension:/i]

/** @type {(v: unknown, max: number) => string} */
const text = (v, max) => (typeof v === 'string' ? v : v == null ? '' : String(v)).slice(0, max)

/**
 * @param {any} raw untrusted report, as parsed from the request body
 * @returns {Report | null} null when there is nothing worth keeping
 */
export function cleanReport(raw) {
  if (!raw || typeof raw !== 'object') return null
  const message = text(raw.message, LIMITS.message).trim()
  const stack = text(raw.stack, LIMITS.stack)
  if (!message) return null
  if (NOISE.some((r) => r.test(message) || r.test(stack))) return null
  // Path only: never the query or the fragment, which may carry a token or an email.
  let page = text(raw.page, LIMITS.page).split(/[?#]/)[0]
  if (!page.startsWith('/')) page = ''
  return {
    type: TYPES.includes(raw.type) ? raw.type : 'error',
    message,
    stack,
    page,
    release: text(raw.release, LIMITS.release).replace(/[^\w.-]/g, ''),
  }
}

// Numbers and ids change between occurrences: neutralised so one bug stays one group.
/**
 * @param {string} m
 * @returns {string}
 */
export function normalizeMessage(m) {
  return m
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, 'U')
    .replace(/\b[0-9a-f]{8,}\b/gi, 'H')
    .replace(/\d+/g, 'N')
}

// First stack line that points at a file, without line numbers, host or build hash.
/**
 * @param {string} stack
 * @returns {string}
 */
export function topFrame(stack) {
  const line = stack.split('\n').map((l) => l.trim()).find((l) => /(https?:|\/)[^\s)]*\.(m?js|tsx?|php)/.test(l))
  if (!line) return ''
  return line
    .replace(/https?:\/\/[^/\s)]+/g, '')
    .replace(/[?#][^\s):]*/g, '')
    .replace(/:\d+(:\d+)?/g, '')
    .replace(/[-.][A-Za-z0-9_]{6,}(\.m?js)/g, '-*$1')
}

/**
 * @param {string} project
 * @param {Report} e
 * @returns {Promise<string>} 16 hex characters
 */
export async function fingerprint(project, e) {
  const base = [project, e.type, normalizeMessage(e.message), topFrame(e.stack)].join('\n')
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(base))
  return [...new Uint8Array(h)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Constant-time token comparison.
/**
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export function safeEqual(a, b) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b)
  let d = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return d === 0
}

/**
 * @typedef {object} Words
 * @property {string} new
 * @property {string} server
 * @property {string} browser
 * @property {string} page
 * @property {string} version
 * @property {(n: number) => string} paused
 */

/** @type {Record<string, Words>} */
const WORDS = {
  en: { new: 'new error', server: 'server', browser: 'browser', page: 'page', version: 'version', paused: (n) => `⏸ More than ${n} new errors in one hour: instant alerts paused, see the next sentinelle run.` },
  fr: { new: 'nouvelle erreur', server: 'serveur', browser: 'navigateur', page: 'page', version: 'version', paused: (n) => `⏸ Plus de ${n} nouvelles erreurs en une heure : alertes en pause, voir la prochaine passe de sentinelle.` },
}
/** @type {(language?: string) => Words} */
export const words = (language) => WORDS[/** @type {string} */ (language)] ?? WORDS.en

// Links are cut out of visitor text: the owner's own bot must not carry someone else's link.
// Telegram also turns @username into a link, even in plain text.
/** @type {(s: string) => string} */
export const withoutLinks = (s) => s
  .replace(/\b(?:https?:\/\/|www\.)\S+/gi, '[link]')
  .replace(/\b[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\/\S*/gi, '[link]')
  .replace(/\b[\w-]+\.(?:com|net|org|io|ru|xyz|top|info|biz|link|click|app|dev|me|co|fr|de|uk|eu|us|cn|in|ly|gg|sh|to|cc|tv|ws|su|tk|ml|ga|cf|gq|site|online|shop|store|live)\b\S*/gi, '[link]')
  .replace(/@\w{5,}/g, '@[user]')

// Telegram alert: plain text (no formatting is interpreted), since the message comes from a visitor.
/**
 * @param {string} project
 * @param {Report} e
 * @param {string} [language] 'en' or 'fr'
 * @returns {string}
 */
export function alertText(project, e, language = 'en') {
  const w = words(language)
  return [
    `🔴 ${project} · ${w.new} (${e.type === 'server' ? w.server : w.browser})`,
    withoutLinks(e.message.slice(0, 200)),
    [e.page && `${w.page} ${withoutLinks(e.page)}`, e.release && `${w.version} ${e.release.slice(0, 7)}`].filter(Boolean).join(' · '),
    withoutLinks(topFrame(e.stack) ?? ''),
  ]
    .filter(Boolean)
    .join('\n')
}
