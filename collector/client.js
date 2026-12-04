// Browser errors -> sentinelle collector. Copy this file into your app as is.
// Sends no cookie, no URL query and nothing about the person: message, stack, page path, version.
//
//   import { watchErrors } from './sentinelle-client.js'
//   const report = watchErrors({ url: 'https://<collector>/report', release: '<commit sha>' })
//   // in an error boundary that catches the error (it then never reaches window):
//   report(error)

/**
 * The browser globals used below, typed by hand (the type check does not load the DOM library).
 * `error` and `reason` are whatever was thrown, hence `any`.
 * @typedef {object} BrowserWindow
 * @property {{ pathname: string }} location
 * @property {{
 *   (type: 'error', listener: (e: { error?: any, message?: string }) => void): void,
 *   (type: 'unhandledrejection', listener: (e: { reason?: any }) => void): void,
 * }} addEventListener
 */

/**
 * @param {{ url: string, release?: string, max?: number }} options
 * @returns {(err: unknown) => void} reports an error you caught yourself
 */
export function watchErrors({ url, release = '', max = 5 } = /** @type {any} */ ({})) {
  const window = /** @type {{ window?: BrowserWindow }} */ (globalThis).window
  if (typeof window === 'undefined' || !url) return () => {}
  let sent = 0
  const seen = new Set()

  /** @type {(type: string, message: unknown, stack: unknown) => void} */
  const send = (type, message, stack) => {
    const key = type + String(message)
    if (sent >= max || seen.has(key)) return
    seen.add(key)
    sent++
    const body = JSON.stringify({
      type,
      message: String(message ?? '').slice(0, 300),
      stack: String(stack ?? '').slice(0, 2000),
      page: window.location.pathname,
      release: String(release).slice(0, 40),
    })
    try {
      // text/plain: a simple request, no CORS preflight; keepalive: still sent if the page closes.
      fetch(url, { method: 'POST', body, keepalive: true, credentials: 'omit', headers: { 'content-type': 'text/plain' } }).catch(() => {})
    } catch {
      /* reporting must never break the app */
    }
  }

  window.addEventListener('error', (e) => {
    if (e.error || e.message) send('error', e.error?.message ?? e.message, e.error?.stack)
  })
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason
    send('rejection', r?.message ?? r, r?.stack)
  })

  return (/** @type {any} */ err) => send('error', err?.message ?? err, err?.stack)
}
