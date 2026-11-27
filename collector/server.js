// Server errors -> sentinelle collector. Copy this file into your app as is.
// Sends nothing about the person: message, stack, route (no query), version.
//
//   Node / Vercel / any server:
//     await reportServerError({ url: '<collector>/report/server', token, project: 'my-app', release }, err, '/api/route')
//   Cloudflare Worker, through a service binding (a Worker cannot call another *.workers.dev
//   of the same account by its public URL):
//     reportServerError({ url: 'https://collector/report/server', token, project, release,
//                         send: (u, i) => env.SENTINELLE.fetch(u, i) }, err, '/route')
//
// Never throws: a failing report must not make the error worse.

/**
 * @param {{ url: string, token?: string, project: string, release?: string, send?: (url: string, init: any) => Promise<unknown> }} options
 * @param {unknown} err
 * @param {string} [where] route or function at fault, starting with /
 * @returns {Promise<void>}
 */
export async function reportServerError({ url, token, project, release = '', send = fetch }, err, where = '') {
  if (!token) return
  const e = err instanceof Error ? err : new Error(String(err))
  try {
    await send(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        project,
        type: 'server',
        message: String(e.message).slice(0, 300),
        stack: String(e.stack ?? '').slice(0, 2000),
        page: String(where).split(/[?#]/)[0].slice(0, 200),
        release: String(release).slice(0, 40),
      }),
      signal: AbortSignal.timeout(3000),
    })
  } catch {
    /* collector unreachable: the error stays in the host's logs */
  }
}
