// Sentinelle collector: browser and server errors of your apps (Cloudflare Worker + D1, free plan).
//   POST /report         browser report sent by client.js, accepted only from an origin in ORIGINS
//   POST /report/server  server error, WRITE_TOKEN (secret); the body names the project
//   GET  /errors         read by `sentinelle run`, READ_TOKEN (secret); ?project=<name>&days=30
//   GET  /health         for an uptime probe
// A never-seen error goes out at once on Telegram (TELEGRAM_TOKEN, TELEGRAM_CHAT), MAX_ALERTS_PER_HOUR at most.
// On the free plan an exceeded quota blocks the Worker: it cannot cost anything.

import { EVICT_AFTER, LIMITS, admission, alertText, cleanReport, fingerprint, safeEqual, words } from './logic.js'

/** @import { Report } from './logic.js' */

// The few Cloudflare types this Worker uses, written by hand (no @cloudflare/workers-types needed).
/**
 * D1 prepared statement: only the calls made below.
 * @typedef {object} D1Statement
 * @property {(...values: unknown[]) => D1Statement} bind
 * @property {() => Promise<{ meta: { changes: number } }>} run
 * @property {() => Promise<Record<string, unknown> | null>} first first row, or null when there is none
 * @property {() => Promise<{ results: Record<string, unknown>[] }>} all
 */
/**
 * @typedef {object} Env bindings, vars and secrets of wrangler.toml
 * @property {{ prepare: (query: string) => D1Statement }} DB D1 database
 * @property {{ limit: (options: { key: string }) => Promise<{ success: boolean }> }} [LIMITER] rate limiting binding
 * @property {string} [ORIGINS] JSON object { "<origin>": "<project>" }
 * @property {string} [LANGUAGE] 'en' (default) or 'fr'
 * @property {string} [MAX_ALERTS_PER_HOUR] browser alerts per hour, 10 by default
 * @property {string} [WRITE_TOKEN] secret for POST /report/server
 * @property {string} [READ_TOKEN] secret for GET /errors
 * @property {string} [TELEGRAM_TOKEN] secret
 * @property {string} [TELEGRAM_CHAT]
 */
/** @typedef {{ waitUntil: (promise: Promise<unknown>) => void }} Ctx */


/** @type {(status: number, headers?: Record<string, string>) => Response} */
const empty = (status, headers = {}) => new Response(null, { status, headers })

export default {
  /**
   * @param {Request} req
   * @param {Env} env
   * @param {Ctx} ctx
   */
  async fetch(req, env, ctx) {
    const { pathname, searchParams } = new URL(req.url)
    if (pathname === '/health') return new Response('ok')
    if (pathname === '/report') return browserReport(req, env, ctx)
    if (pathname === '/report/server' && req.method === 'POST') return serverReport(req, env, ctx)
    if (pathname === '/errors' && req.method === 'GET') return list(req, env, searchParams)
    return empty(404)
  },

  // Every night: forget what did not happen again for 90 days.
  /**
   * @param {unknown} _event
   * @param {Env} env
   */
  async scheduled(_event, env) {
    await env.DB.prepare('DELETE FROM errors WHERE last_seen < ?').bind(Date.now() - 90 * 864e5).run()
  },
}

/** Allowed origins, origin -> project. @type {(env: Env) => Record<string, string>} */
const origins = (env) => {
  try {
    return JSON.parse(env.ORIGINS || '{}')
  } catch {
    return {} // invalid config: refuse everything
  }
}

/** @type {(req: Request) => string} */
const bearer = (req) => (req.headers.get('authorization') ?? '').replace(/^Bearer /, '')

/** @param {Request} req */
async function readBody(req) {
  if (Number(req.headers.get('content-length') ?? 0) > LIMITS.body) return { status: 413 }
  // Read in chunks and stop past the limit: a body without content-length is never read in full.
  let body = ''
  if (req.body) {
    const reader = req.body.getReader()
    const decoder = new TextDecoder()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      body += decoder.decode(value, { stream: true })
      if (body.length > LIMITS.body) { await reader.cancel(); return { status: 413 } }
    }
    body += decoder.decode()
  }
  try {
    return { raw: JSON.parse(body) }
  } catch {
    return { status: 400 }
  }
}

/**
 * @param {Env} env
 * @param {string} key
 */
async function underLimit(env, key) {
  if (!env.LIMITER) return true
  const { success } = await env.LIMITER.limit({ key })
  return success
}

/**
 * @param {Request} req
 * @param {Env} env
 * @param {Ctx} ctx
 */
async function browserReport(req, env, ctx) {
  const origin = req.headers.get('origin') ?? ''
  const known = origins(env)
  const project = Object.hasOwn(known, origin) ? known[origin] : null
  if (!project) return empty(403)

  const cors = { 'access-control-allow-origin': origin, vary: 'origin' }
  if (req.method === 'OPTIONS') {
    return empty(204, { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type', 'access-control-max-age': '86400' })
  }
  if (req.method !== 'POST') return empty(405, cors)
  if (!(await underLimit(env, req.headers.get('cf-connecting-ip') ?? '?'))) return empty(429, cors)

  const { raw, status } = await readBody(req)
  if (status) return empty(status, cors)
  const e = cleanReport(raw)
  if (e && e.type === 'server') e.type = 'error' // a browser does not speak for the server
  if (e) await store(env, ctx, project, e)
  return empty(204, cors)
}

/**
 * @param {Request} req
 * @param {Env} env
 * @param {Ctx} ctx
 */
async function serverReport(req, env, ctx) {
  if (!env.WRITE_TOKEN) return empty(503)
  if (!safeEqual(bearer(req), env.WRITE_TOKEN)) return empty(401)
  const { raw, status } = await readBody(req)
  if (status) return empty(status)
  const project = typeof raw?.project === 'string' ? raw.project : ''
  if (!Object.values(origins(env)).includes(project)) return empty(400)
  if (!(await underLimit(env, `server:${project}`))) return empty(429)
  const e = cleanReport({ ...raw, type: 'server' })
  if (e) await store(env, ctx, project, e)
  return empty(204)
}

/**
 * @param {Env} env
 * @param {Ctx} ctx
 * @param {string} project
 * @param {Report} e
 */
async function store(env, ctx, project, e) {
  const id = await fingerprint(project, e)
  const now = Date.now()
  const updated = await env.DB.prepare(
    'UPDATE errors SET last_seen = ?, count = count + 1, page = ?, release = ? WHERE project = ? AND fingerprint = ?',
  ).bind(now, e.page, e.release, project, id).run()
  if (updated.meta.changes > 0) return

  // New error: capped per project, so a flood of forged reports cannot fill the database;
  // browser reports (forgeable) only get their share, server errors keep room.
  // COUNT always returns one row; SUM is null when the project holds nothing.
  const { n, browser } = /** @type {{ n: number, browser: number | null }} */ (await env.DB.prepare(
    "SELECT COUNT(*) AS n, SUM(type != 'server') AS browser FROM errors WHERE project = ?",
  ).bind(project).first())
  const decision = admission({ n, browser: browser ?? 0 }, e.type)
  if (decision === 'refuse') return
  if (decision === 'evict-browser') {
    const evicted = await env.DB.prepare(
      "DELETE FROM errors WHERE rowid = (SELECT rowid FROM errors WHERE project = ? AND type != 'server' AND last_seen < ? ORDER BY last_seen ASC LIMIT 1)",
    ).bind(project, now - EVICT_AFTER).run()
    if (!evicted.meta.changes) return // only recent errors: keep them, drop the new one
  }
  const inserted = await env.DB.prepare(
    'INSERT OR IGNORE INTO errors (project, fingerprint, type, message, stack, page, release, first_seen, last_seen, count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)',
  ).bind(project, id, e.type, e.message, e.stack, e.page, e.release, now, now).run()
  if (inserted.meta.changes > 0) ctx.waitUntil(alert(env, project, e, now))
}

// Instant alert, capped per hour (one pause message past the limit, then the next
// `sentinelle run` files everything). Browser and server errors have separate caps, so
// forged browser reports cannot silence the server, and a crash loop cannot flood the chat.
/**
 * @param {Env} env
 * @param {string} project
 * @param {Report} e
 * @param {number} now
 */
async function alert(env, project, e, now) {
  if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT) return
  const server = e.type === 'server'
  const max = server ? 30 : Number(env.MAX_ALERTS_PER_HOUR) || 10
  const { n } = /** @type {{ n: number }} */ (await env.DB.prepare(`SELECT COUNT(*) AS n FROM errors WHERE first_seen > ? AND type ${server ? '=' : '!='} 'server'`).bind(now - 3600e3).first())
  if (n > max + 1) return
  const text = n === max + 1 ? words(env.LANGUAGE).paused(max) : alertText(project, e, env.LANGUAGE)
  try {
    await fetch(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT, text, link_preview_options: { is_disabled: true } }),
    })
  } catch {
    /* the next sentinelle run is the safety net */
  }
}

/**
 * @param {Request} req
 * @param {Env} env
 * @param {URLSearchParams} params
 */
async function list(req, env, params) {
  if (!env.READ_TOKEN) return empty(503)
  if (!safeEqual(bearer(req), env.READ_TOKEN)) return empty(401)
  const project = params.get('project')
  if (!project) return empty(400)
  const days = Math.min(Math.max(Number(params.get('days')) || 30, 1), 90)
  const { results } = await env.DB.prepare(
    'SELECT fingerprint, type, message, stack, page, release, first_seen, last_seen, count FROM errors WHERE project = ? AND last_seen >= ? ORDER BY first_seen DESC LIMIT 200',
  ).bind(project, Date.now() - days * 864e5).all()
  return Response.json(results, { headers: { 'cache-control': 'no-store' } })
}
