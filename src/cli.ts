import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { DEFAULTS, activeProjects, load, save } from './config.ts'
import { configPath, expand, stateDir } from './paths.ts'
import { runAll } from './run.ts'
import { add, remove } from './commands/add.ts'
import * as schedule from './commands/schedule.ts'
import * as collector from './commands/collector.ts'
import { telegramSetup, uptimeSetup } from './commands/interactive.ts'
import { has, run } from './exec.ts'
import { getSecret } from './secrets.ts'
import type { Language, LoadedConfig } from './types.ts'

const HELP = `sentinelle: vulnerabilities, end of life, outdated majors, production errors and uptime
of your apps. Alerts only when something is new.

Usage:
  sentinelle init [--language en|fr]       create the config file
  sentinelle add <dir> [--url URL] [--errors] [--name NAME] [--branch BRANCH]
  sentinelle remove <name>                 pause a project (state kept)
  sentinelle list                          watched projects
  sentinelle run [name] [--errors] [--dry-run] [--inject-test] [--baseline]
                                           --baseline: record what exists as already reported, send nothing
  sentinelle schedule install|uninstall|status
  sentinelle collector deploy              deploy the error collector (Cloudflare, free plan)
  sentinelle telegram                      create the Telegram bot for alerts (interactive)
  sentinelle uptime [name]                 set up UptimeRobot probes (interactive)
  sentinelle doctor                        check tools, secrets and schedule

Config: ${configPath()}  (SENTINELLE_CONFIG to override)
Docs:   https://github.com/stanislasbreguet-lang/sentinelle`

/** Why sentinelle cannot run on this system, or null. */
export function unsupportedSystem(platform: string = process.platform): string | null {
  if (platform === 'win32') return 'Windows is not supported: run sentinelle in WSL, or on GitHub Actions with templates/github-actions.yml.'
  return null
}

export async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv
  const { values: o, positionals: args } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      url: { type: 'string' }, name: { type: 'string' }, branch: { type: 'string' }, language: { type: 'string' },
      errors: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'inject-test': { type: 'boolean' }, baseline: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  })
  if (!command || command === 'help' || o.help) return void console.log(HELP)
  const unsupported = unsupportedSystem()
  if (unsupported) throw new Error(unsupported)
  if (command === 'doctor') return doctor()
  const config = load()
  const needConfig = () => {
    if (config._missing) throw new Error(`No config yet: run \`sentinelle init\` (${config._file}).`)
  }
  const known = (name: string | undefined) => {
    if (name && !config.projects.some((p) => p.name === name)) throw new Error(`No project named ${name}. See \`sentinelle list\`.`)
  }

  switch (command) {
    case 'init': {
      if (!config._missing) return void console.log(`Config already exists: ${config._file}`)
      config.language = (o.language as Language | undefined) ?? (/^fr/i.test(process.env.LANG ?? '') ? 'fr' : 'en')
      console.log(`Config created: ${save(config)}\nNext: sentinelle add <project folder> --url <production url>`)
      return
    }
    case 'add': {
      needConfig()
      if (!args[0]) throw new Error('Usage: sentinelle add <dir> [--url URL] [--errors]')
      const { project, created } = add(config, args[0], { url: o.url, name: o.name, branch: o.branch, errors: o.errors })
      console.log(`${created ? 'Added' : 'Enabled again'}: ${project.name} (${project.repo || 'no GitHub remote'}, branch ${project.branch})`)
      if (project.errors) console.log('Errors: run `sentinelle collector deploy`, then wire collector/client.js and collector/server.js into the app (README).')
      if (project.url) console.log(`Uptime: sentinelle uptime ${project.name}`)
      console.log(`Check: sentinelle run ${project.name} --dry-run`)
      return
    }
    case 'remove':
      needConfig()
      if (!args[0]) throw new Error('Usage: sentinelle remove <name>')
      console.log(`${remove(config, args[0]).name} paused.`)
      return
    case 'list':
      needConfig()
      for (const p of config.projects) console.log(`${p.enabled === false ? '·' : '●'} ${p.name}  ${p.repo || p.path}  ${p.url || ''}${p.errors ? '  [errors]' : ''}`)
      return
    case 'run': {
      needConfig()
      known(args[0])
      const failures = await runAll(config, { mode: o.errors ? 'errors' : 'all', only: args[0], dryRun: o['dry-run'], injectTest: o['inject-test'], baseline: o.baseline })
      process.exitCode = failures ? 1 : 0
      return
    }
    case 'schedule': {
      needConfig()
      const action = args[0] ?? 'status'
      if (action === 'install') console.log(`Scheduled with ${schedule.install(config, path.join(stateDir(config), 'logs'))}: daily at ${config.schedule.daily}, errors every ${config.schedule.errorsEveryMinutes} min.`)
      else if (action === 'uninstall') { schedule.uninstall(config); console.log('Schedule removed.') }
      else console.log(schedule.status(config).join('\n'))
      return
    }
    case 'collector': {
      needConfig()
      if (args[0] !== 'deploy') throw new Error('Usage: sentinelle collector deploy')
      const r = await collector.deploy(config)
      console.log(`Collector online: ${r.url}\nAllowed origins: ${JSON.stringify(r.origins)}\nInstant Telegram alerts: ${r.telegram ? 'on' : 'off'}`)
      return
    }
    case 'telegram':
      needConfig()
      return telegramSetup(config)
    case 'uptime':
      needConfig()
      known(args[0])
      return uptimeSetup(config, activeProjects(config, args[0]))
    default:
      throw new Error(`Unknown command "${command}". See \`sentinelle help\`.`)
  }
}

function doctor(): void {
  const line = (ok: boolean, what: string, hint = '') => console.log(`${ok ? '✓' : '✗'} ${what}${!ok && hint ? `  → ${hint}` : ''}`)
  line(Number(process.versions.node.split('.')[0]) >= 22, `node ${process.versions.node}`, 'Node 22 or newer')
  let config: LoadedConfig & { _broken?: boolean }
  try {
    config = load()
  } catch (err) {
    // A broken config must not hide everything else doctor can tell.
    line(false, (err as Error).message, 'fix the file, then run sentinelle doctor again')
    config = { ...structuredClone(DEFAULTS), _file: configPath(), _missing: true, _broken: true }
  }
  if (!config._broken) line(!config._missing, `config ${config._file}`, 'sentinelle init')
  line(has('git'), 'git')
  line(run('gh', ['auth', 'status']).code === 0, 'gh logged in (issues and pull requests)', 'gh auth login')
  line(has('npm'), 'npm (npm projects)')
  line(has('composer'), 'composer (PHP projects)', 'optional')
  line(has(expand(config.checks.news.command)), `${config.checks.news.command} (security news)`, 'optional: https://github.com/yoanbernabeu/stackalarm')
  // A secrets file others can read makes getSecret throw: say it instead of stopping here.
  const secret = (name: string) => {
    try {
      return getSecret(name)
    } catch (err) {
      line(false, (err as Error).message)
      return ''
    }
  }
  if (config.collector.url) {
    line(Boolean(secret(config.collector.readSecret)), `collector read token (${config.collector.readSecret})`, 'sentinelle collector deploy')
  }
  const tg = config.alerts.telegram
  line(Boolean(secret(tg.tokenSecret) && secret(tg.chatSecret)), 'Telegram bot', 'optional: sentinelle telegram')
  if (!config._missing) console.log(schedule.status(config).join('\n'))
  const log = path.join(stateDir(config), 'sentinelle.log')
  if (fs.existsSync(log)) console.log(`Last log lines (${log}):\n${fs.readFileSync(log, 'utf8').trim().split('\n').slice(-5).join('\n')}`)
}
