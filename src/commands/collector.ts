import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { save } from '../config.ts'
import { stateDir } from '../paths.ts'
import { run } from '../exec.ts'
import { getSecret, setSecret } from '../secrets.ts'
import type { RunOptions } from '../exec.ts'
import type { CommandResult, Config, LoadedConfig } from '../types.ts'

// Deploys the error collector on the Cloudflare account wrangler is logged into (free plan):
// D1 database, schema, Worker, tokens. Allowed origins come from the projects with "errors": true.
// Run it again after adding or removing such a project.

const WRANGLER = ['-y', 'wrangler@4.168.0']
const SOURCE = fileURLToPath(new URL('../../collector/', import.meta.url))

export function origins(config: Config): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of config.projects) {
    if (p.enabled === false || !p.errors || !p.url) continue
    const u = new URL(p.url)
    out[u.origin] = p.name
    // A site often redirects from the apex to www or back: browsers then send the other origin.
    const twin = new URL(u.origin)
    twin.hostname = u.hostname.startsWith('www.') ? u.hostname.slice(4) : `www.${u.hostname}`
    if (!(twin.origin in out)) out[twin.origin] = p.name
  }
  return out
}

function wrangler(args: string[], opts: RunOptions = {}): CommandResult {
  return run('npx', [...WRANGLER, ...args], { timeout: 300_000, ...opts })
}

// A token missing here while the Worker already has one: another machine deployed it.
// Making a new one would cut off every app that sends errors with the current one.
function ensureToken(name: string, deployedSecrets: string[], workerKey: string): string {
  let value = getSecret(name)
  if (!value) {
    if (deployedSecrets.includes(workerKey)) {
      throw new Error(`the collector already has a ${workerKey} but this machine does not know it: copy secret "${name}" from the machine that deployed it (README, "Secrets"), then deploy again`)
    }
    value = crypto.randomBytes(32).toString('hex')
    setSecret(name, value)
  }
  return value
}

/**
 * Names of the paid subscriptions in a Cloudflare /subscriptions answer: [] on the free plan,
 * null when the answer says nothing (no access, error).
 */
// The fields read from Cloudflare and wrangler JSON answers.
export interface CloudflareSubscriptions {
  success?: boolean
  result?: { price?: number | string; rate_plan?: { public_name?: string; id?: string } }[]
}
interface WranglerWhoami {
  accounts?: { id: string }[]
}
interface WranglerD1 {
  name: string
  uuid?: string
}

export function paidPlans(answer: CloudflareSubscriptions | null | undefined): string[] | null {
  if (!answer?.success || !Array.isArray(answer.result)) return null
  return answer.result.filter((s) => Number(s.price) > 0).map((s) => s.rate_plan?.public_name || s.rate_plan?.id || 'paid plan')
}

// On the free plan, Cloudflare stops what goes over its quotas instead of billing it: that is
// what makes the collector free. A paid subscription changes that, so deploy says it.
export async function planNotice(work: string, log: (message: string) => void): Promise<void> {
  try {
    const who: WranglerWhoami = JSON.parse(wrangler(['whoami', '--json'], { cwd: work }).stdout)
    const token = wrangler(['auth', 'token'], { cwd: work }).stdout.trim().split('\n').at(-1)
    const accounts = who.accounts ?? []
    const account = process.env.CLOUDFLARE_ACCOUNT_ID || (accounts.length === 1 ? accounts[0].id : null)
    if (!account || !token) throw new Error()
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/subscriptions`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    })
    const paid = paidPlans((await res.json()) as CloudflareSubscriptions)
    if (paid === null) throw new Error()
    if (paid.length) log(`Cloudflare: this account has ${paid.join(', ')}. Usage beyond the included quotas is billed; the collector keeps its own usage low (rate limit, caps), but it is no longer free by construction.`)
    else log('Cloudflare: free plan. Over its quotas, requests are refused, never billed.')
  } catch {
    log('Cloudflare: plan not read. On the free plan nothing is ever billed; check Workers & Pages > Plans in the dashboard.')
  }
}

export async function deploy(config: LoadedConfig, log: (message: string) => void = console.log): Promise<{ url: string; origins: Record<string, string>; telegram: boolean }> {
  const c = config.collector
  for (const p of config.projects) {
    if (p.enabled !== false && p.errors && !p.url) log(`${p.name}: no url, so the collector will refuse its reports (sentinelle add <dir> --url <production url>).`)
  }
  const work = path.join(stateDir(config), 'collector')
  fs.rmSync(work, { recursive: true, force: true })
  fs.mkdirSync(work, { recursive: true })
  fs.cpSync(path.join(SOURCE, 'src'), path.join(work, 'src'), { recursive: true })
  fs.copyFileSync(path.join(SOURCE, 'schema.sql'), path.join(work, 'schema.sql'))

  // wrangler whoami exits 0 even when logged out: read what it says.
  const who = wrangler(['whoami'], { cwd: work })
  if (who.code !== 0 || /not authenticated|not logged in/i.test(who.stdout + who.stderr)) {
    throw new Error('wrangler is not logged in: run `npx wrangler login` in a terminal, then try again.')
  }
  await planNotice(work, log)

  const dbName = c.databaseName || c.workerName
  if (!c.d1Id) {
    // Already there (config lost, second machine): reuse it.
    const list = wrangler(['d1', 'list', '--json'], { cwd: work })
    let existing: string | undefined
    try { existing = (JSON.parse(list.stdout) as WranglerD1[]).find((d) => d.name === dbName)?.uuid } catch { /* create below */ }
    if (existing) {
      c.d1Id = existing
      log(`D1 database ${dbName} found`)
    } else {
      const r = wrangler(['d1', 'create', dbName], { cwd: work })
      const id = (r.stdout + r.stderr).match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/)?.[0]
      if (!id) throw new Error(`D1 database not created: ${(r.stderr || r.stdout).slice(0, 400)}`)
      c.d1Id = id
      log(`D1 database ${dbName} created`)
    }
    save(config)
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

  // Must be known for sure: guessing "none" would replace the tokens the apps use.
  const listed = wrangler(['secret', 'list', '--format', 'json'], { cwd: work })
  let deployedSecrets: string[]
  try {
    if (listed.code !== 0) throw new Error()
    deployedSecrets = (JSON.parse(listed.stdout.slice(listed.stdout.indexOf('['))) as { name: string }[]).map((s) => s.name)
  } catch {
    throw new Error(`cannot list the collector's secrets, so its tokens are left as they are: ${(listed.stderr || listed.stdout).slice(0, 300)}`)
  }
  const secrets: Record<string, string> = { READ_TOKEN: ensureToken(c.readSecret, deployedSecrets, 'READ_TOKEN'), WRITE_TOKEN: ensureToken(c.writeSecret, deployedSecrets, 'WRITE_TOKEN') }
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
