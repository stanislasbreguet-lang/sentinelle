import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { save } from '../config.js'
import { stateDir } from '../paths.js'
import { run } from '../exec.js'
import { getSecret, setSecret } from '../secrets.js'

// Deploys the error collector on the Cloudflare account wrangler is logged into (free plan):
// D1 database, schema, Worker, tokens. Allowed origins come from the projects with "errors": true.
// Run it again after adding or removing such a project.

const WRANGLER = ['-y', 'wrangler@4.168.0']
const SOURCE = fileURLToPath(new URL('../../collector/', import.meta.url))

export function origins(config) {
  const out = {}
  for (const p of config.projects) {
    if (p.enabled === false || !p.errors || !p.url) continue
    out[new URL(p.url).origin] = p.name
  }
  return out
}

function wrangler(args, opts = {}) {
  return run('npx', [...WRANGLER, ...args], { timeout: 300_000, ...opts })
}

function ensureToken(name) {
  let value = getSecret(name)
  if (!value) {
    value = crypto.randomBytes(32).toString('hex')
    setSecret(name, value)
  }
  return value
}

export function deploy(config, log = console.log) {
  const c = config.collector
  for (const p of config.projects) {
    if (p.enabled !== false && p.errors && !p.url) log(`${p.name}: no url, so the collector will refuse its reports (sentinelle add <dir> --url <production url>).`)
  }
  const work = path.join(stateDir(config), 'collector')
  fs.rmSync(work, { recursive: true, force: true })
  fs.mkdirSync(work, { recursive: true })
  fs.cpSync(path.join(SOURCE, 'src'), path.join(work, 'src'), { recursive: true })
  fs.copyFileSync(path.join(SOURCE, 'schema.sql'), path.join(work, 'schema.sql'))

  if (wrangler(['whoami'], { cwd: work }).code !== 0) throw new Error('wrangler is not logged in: run `npx wrangler login` in a terminal, then try again.')

  if (!c.d1Id) {
    const r = wrangler(['d1', 'create', c.databaseName || c.workerName], { cwd: work })
    const id = (r.stdout + r.stderr).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0]
    if (!id) throw new Error(`D1 database not created: ${(r.stderr || r.stdout).slice(0, 400)}`)
    c.d1Id = id
    save(config)
    log(`D1 database ${c.databaseName || c.workerName} created`)
  }

  const toml = fs
    .readFileSync(path.join(SOURCE, 'wrangler.template.toml'), 'utf8')
    .replace('__DB_NAME__', c.databaseName || c.workerName)
    .replaceAll('__NAME__', c.workerName)
    .replace('__D1_ID__', c.d1Id)
    .replace('__ORIGINS__', JSON.stringify(origins(config)))
    .replace('__LANGUAGE__', config.language)
  fs.writeFileSync(path.join(work, 'wrangler.toml'), toml)

  const schema = wrangler(['d1', 'execute', c.databaseName || c.workerName, '--remote', '--file', 'schema.sql'], { cwd: work })
  if (schema.code !== 0) throw new Error(`schema: ${schema.stderr.slice(0, 400)}`)
  const d = wrangler(['deploy'], { cwd: work })
  if (d.code !== 0) throw new Error(`deploy: ${d.stderr.slice(0, 400)}`)
  const url = (d.stdout + d.stderr).match(/https:\/\/[\w.-]+\.workers\.dev/)?.[0]
  if (!url) throw new Error('Worker URL not found in the deploy output')

  const secrets = { READ_TOKEN: ensureToken(c.readSecret), WRITE_TOKEN: ensureToken(c.writeSecret) }
  const tg = config.alerts.telegram
  const tgToken = getSecret(tg.tokenSecret), tgChat = getSecret(tg.chatSecret)
  if (tgToken && tgChat) Object.assign(secrets, { TELEGRAM_TOKEN: tgToken, TELEGRAM_CHAT: tgChat })
  else log('Telegram not set up: no instant alerts (run `sentinelle telegram`, then deploy again).')
  for (const [k, v] of Object.entries(secrets)) {
    const r = wrangler(['secret', 'put', k], { cwd: work, input: v })
    if (r.code !== 0) throw new Error(`secret ${k}: ${r.stderr.slice(0, 300)}`)
  }

  c.url = url
  save(config)
  return { url, origins: origins(config), telegram: Boolean(tgToken && tgChat) }
}
