// Browser errors -> sentinelle collector. Copy this file into your app as is.
// Sends no cookie, no URL query and nothing about the person: message, stack, page path, version.
//
//   import { watchErrors } from './sentinelle-client.js'
//   const report = watchErrors({ url: 'https://<collector>/report', release: '<commit sha>' })
//   // in an error boundary that catches the error (it then never reaches window):
//   report(error)

/**
 * @param {{ url: string, release?: string, max?: number }} options
 * @returns {(err: unknown) => void} reports an error you caught yourself
 */
export function watchErrors({ url, release = '', max = 5 } = /** @type {any} */ ({})) {
  if (typeof window === 'undefined' || !url) return () => {}
  let sent = 0
  const seen = new Set()

  const send = (type, message, stack) => {
    const key = type + String(message)
    if (sent >= max || seen.has(key)) return
    seen.add(key)
    sent++
    const body = JSON.stringify({
      type,
      message: String(message ?? '').slice(0, 300),
      stack: String(stack ?? '').slice(0, 2000),
      page: location.pathname,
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

  return (err) => send('error', err?.message ?? err, err?.stack)
}
