import readline from 'node:readline'
import { run } from '../exec.js'
import { save } from '../config.js'
import { setSecret } from '../secrets.js'

// Guided steps only a human can do: creating a Telegram bot, adding uptime probes.

const bold = (s) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s)
const step = (s) => console.log(`  • ${s}`)

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true })
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s) }
    rl.question(`  ${question} `, (answer) => {
      rl.close()
      if (hidden) process.stdout.write('\n')
      resolve(answer.trim())
    })
  })
}

export function openUrl(url) {
  const cmd = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]]
  if (run(...cmd).code !== 0) console.log(`  Open: ${url}`)
}

function requireTty() {
  if (!process.stdin.isTTY) throw new Error('This command asks questions: run it in a terminal.')
}

const tg = async (token, method, body) => {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  })
  return res.json()
}

export async function telegramSetup(config) {
  requireTty()
  const conf = config.alerts.telegram
  console.log(bold('\n1/3 Create the bot'))
  console.log('  sentinelle and the collector will write to you, and only you, through this bot.')
  openUrl('https://web.telegram.org/k/#@BotFather')
  step('Send /newbot to BotFather, choose a display name, then a username ending in "bot".')
  step('BotFather answers with a token like 123456789:AA… : copy it.')
  let token, bot
  for (;;) {
    token = await ask('Paste the bot token:', { hidden: true })
    bot = (await tg(token, 'getMe').catch(() => ({}))).result?.username
    if (bot) break
    console.log('  Telegram refused this token, try again.')
  }
  console.log(`  Bot found: @${bot}`)

  console.log(bold('\n2/3 Open the conversation'))
  openUrl(`https://web.telegram.org/k/#@${bot}`)
  step(`Press Start (or send "hello") in the conversation with @${bot}.`)
  await ask('Press Enter once sent')
  let chat, name
  for (let i = 0; i < 20 && !chat; i++) {
    const msgs = ((await tg(token, 'getUpdates').catch(() => ({}))).result ?? []).map((u) => u.message).filter((m) => m?.chat?.type === 'private')
    const last = msgs.at(-1)
    if (last) { chat = String(last.chat.id); name = last.chat.first_name }
    else await new Promise((r) => setTimeout(r, 3000))
  }
  if (!chat) throw new Error('No message reached the bot. Run `sentinelle telegram` again.')
  if (!/^y/i.test(await ask(`Is ${name} you? [y/N]`))) throw new Error('Stopped: not your conversation.')

  console.log(bold('\n3/3 Store and test'))
  const where = setSecret(conf.tokenSecret, token)
  setSecret(conf.chatSecret, chat)
  console.log(`  Token and chat stored in ${where} (${conf.tokenSecret}, ${conf.chatSecret}).`)
  await tg(token, 'sendMessage', { chat_id: chat, text: '✅ sentinelle: alerts will arrive here.' })
  if (/^y/i.test(await ask('Also send the daily summaries here? [y/N]'))) {
    conf.enabled = true
    save(config)
  }
  console.log('\n  Done. Run `sentinelle collector deploy` so the collector alerts here instantly.')
}

export async function uptimeSetup(config, projects) {
  requireTty()
  const interval = config.uptime?.intervalMinutes ?? 5
  const urls = projects.flatMap((p) => [p.url, ...(p.probes ?? [])].filter(Boolean).map((url) => ({ name: p.name, url })))
  if (!urls.length) throw new Error('No URL to probe: set "url" (and optional "probes") on the project.')
  console.log(bold('\nUptimeRobot (free plan, no card needed)'))
  openUrl('https://dashboard.uptimerobot.com/')
  step('Log in, or create a free account. Decline any paid trial: the free plan is enough.')
  await ask('Logged in? Press Enter')
  for (const [i, { name, url }] of urls.entries()) {
    console.log(bold(`\nProbe ${i + 1}/${urls.length}: ${url}`))
    const res = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000) }).catch(() => null)
    console.log(res && res.status < 400 ? `  Answers ${res.status}: ready to watch.` : `  Answers ${res?.status ?? 'nothing'} right now: check the URL first.`)
    step('"+ New monitor", type HTTP(s).')
    step(`URL: ${url}   Name: ${name} (${new URL(url).host})`)
    step(`Interval: ${interval} minutes. Alert: your email.`)
    step('Create monitor.')
    await ask('Created? Press Enter')
  }
  console.log('\n  Done. An outage sends an email, and so does the recovery.')
}
