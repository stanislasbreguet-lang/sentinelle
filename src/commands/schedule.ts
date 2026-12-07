import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expand, home } from '../paths.ts'
import { run } from '../exec.ts'
import type { Config } from '../types.ts'

// Runs sentinelle on this machine: once a day (all checks) and every N minutes (errors).
// macOS: two launchd agents. Linux: two systemd user timers, or cron when systemd is absent.

const CLI = fileURLToPath(new URL(`../../bin/sentinelle${path.extname(import.meta.url)}`, import.meta.url))

/** One scheduled run: a daily time (hour, minute) or a period in minutes (every). */
export interface Job {
  id: string
  args: string[]
  hour?: number
  minute?: number
  every?: number
  env: Record<string, string | undefined>
}

// Folders the jobs always get, after node's and the tools' own (macOS: where Homebrew installs).
const SYSTEM_PATH: Record<string, string[]> = {
  darwin: ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'],
  linux: ['/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'],
}

/** What the jobs run besides system commands. composer is a php script; npx runs wrangler. */
const TOOLS = ['git', 'gh', 'npm', 'npx', 'composer', 'php']

/**
 * The jobs' PATH: node's folder, the folder of each tool found on the current PATH, then the
 * system folders. Not the whole shell PATH, which drags editor shims and the like into the jobs.
 * A tool given as a path (news command) brings its own folder.
 */
export function jobPath(tools: string[], searched: string = process.env.PATH ?? '', node: string = process.execPath, platform: string = process.platform, exists: (file: string) => boolean = fs.existsSync): string {
  const dirs = searched.split(path.delimiter).filter(Boolean)
  const found = tools.map((t) => (t.includes('/') ? path.resolve(path.dirname(t)) : dirs.find((d) => exists(path.join(d, t)))))
  const all = [path.dirname(node), ...found, ...(SYSTEM_PATH[platform] ?? SYSTEM_PATH.linux)]
  return [...new Set(all.filter((d): d is string => Boolean(d)))].join(path.delimiter)
}

/**
 * The jobs' environment. The session bus so secret-tool and notify-send work on Linux; the SSH
 * agent so git can fetch over SSH, except on macOS where launchd hands agents its own live socket
 * and a copy would go stale at the next reboot. Secrets are never copied here: the jobs read the
 * keychain or the secrets file (see secrets.ts).
 */
export function jobEnv(env: Record<string, string | undefined>, platform: string, jobsPath: string): Record<string, string | undefined> {
  const keep = ['SENTINELLE_CONFIG', 'SENTINELLE_STATE', 'SENTINELLE_SECRETS_FILE', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR']
  if (platform !== 'darwin') keep.push('SSH_AUTH_SOCK')
  return { PATH: jobsPath, ...Object.fromEntries(keep.filter((k) => env[k]).map((k) => [k, env[k]])) }
}

function jobs(config: Config): Job[] {
  const [hour, minute] = String(config.schedule.daily || '08:37').split(':').map(Number)
  const news = config.checks.news.command ? [expand(config.checks.news.command)] : []
  const env = jobEnv(process.env, process.platform, jobPath([...TOOLS, ...news]))
  return [
    { id: 'daily', args: ['run'], hour, minute },
    { id: 'errors', args: ['run', '--errors'], every: Number(config.schedule.errorsEveryMinutes) || 60 },
  ].map((j) => ({ ...j, env }))
}

function guardInstall(): void {
  if (CLI.includes(`${path.sep}_npx${path.sep}`)) {
    throw new Error('sentinelle runs from the npx cache, which can be wiped. Install it first: npm i -g sentinelle-cli')
  }
}

const label = (config: Config, id: string): string => `${config.schedule.label || 'io.github.sentinelle'}.${id}`
const xml = (s: string | undefined): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')

function plist(config: Config, job: Job, logDir: string): string {
  const args = [process.execPath, CLI, ...job.args].map((a) => `<string>${xml(a)}</string>`).join('')
  const when = job.every
    ? `<key>StartInterval</key><integer>${job.every * 60}</integer>`
    : `<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${job.hour}</integer><key>Minute</key><integer>${job.minute}</integer></dict>`
  const env = Object.entries(job.env).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label(config, job.id)}</string>
  <key>ProgramArguments</key><array>${args}</array>
  ${when}
  <key>EnvironmentVariables</key><dict>${env}</dict>
  <key>LowPriorityIO</key><true/>
  <key>Nice</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(path.join(logDir, `${job.id}.out`))}</string>
  <key>StandardErrorPath</key><string>${xml(path.join(logDir, `${job.id}.err`))}</string>
</dict></plist>
`
}

const agentsDir = () => path.join(home(), 'Library', 'LaunchAgents')
const unitsDir = () => path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'systemd', 'user')
const hasSystemd = () => run('systemctl', ['--user', 'show-environment']).code === 0
const CRON_MARK = '# sentinelle'
const shq = (s: string | undefined): string => `'${String(s).replace(/'/g, `'\\''`)}'`
// systemd expands %x specifiers in unit files: a literal % is %%.
const sdq = (s: string): string => `"${String(s).replace(/["\\]/g, '\\$&').replace(/%/g, '%%')}"`

export function systemdService(job: Job, node: string = process.execPath, cli: string = CLI): string {
  const env = Object.entries(job.env).map(([k, v]) => `Environment=${sdq(`${k}=${v}`)}`).join('\n')
  return `[Unit]\nDescription=sentinelle ${job.id}\n\n[Service]\nType=oneshot\nNice=10\n${env}\nExecStart=${sdq(node)} ${sdq(cli)} ${job.args.join(' ')}\n`
}

// cron reads an unescaped % as a newline.
export function cronLine(job: Job, logDir: string, node: string = process.execPath, cli: string = CLI): string {
  const q = (s: string | undefined) => shq(s).replace(/%/g, '\\%')
  const when = !job.every ? `${job.minute} ${job.hour} * * *` : job.every >= 60 ? `0 */${Math.max(1, Math.round(job.every / 60))} * * *` : `*/${job.every} * * * *`
  const env = Object.entries(job.env).map(([k, v]) => `${k}=${q(v)}`).join(' ')
  return `${when} ${env} ${q(node)} ${q(cli)} ${job.args.join(' ')} >> ${q(path.join(logDir, `${job.id}.log`))} 2>&1 ${CRON_MARK}`
}

export function install(config: Config, logDir: string): string {
  guardInstall()
  fs.mkdirSync(logDir, { recursive: true })
  const uid = process.getuid?.()
  if (process.platform === 'darwin') {
    for (const job of jobs(config)) {
      const file = path.join(agentsDir(), `${label(config, job.id)}.plist`)
      run('launchctl', ['bootout', `gui/${uid}/${label(config, job.id)}`])
      fs.mkdirSync(agentsDir(), { recursive: true })
      fs.writeFileSync(file, plist(config, job, logDir))
      const r = run('launchctl', ['bootstrap', `gui/${uid}`, file])
      if (r.code !== 0) throw new Error(`launchctl: ${r.stderr}`)
    }
    return 'launchd'
  }
  if (process.platform === 'linux' && hasSystemd()) {
    fs.mkdirSync(unitsDir(), { recursive: true })
    for (const job of jobs(config)) {
      fs.writeFileSync(path.join(unitsDir(), `sentinelle-${job.id}.service`), systemdService(job))
      const timer = job.every ? `OnBootSec=5min\nOnUnitActiveSec=${job.every}min` : `OnCalendar=*-*-* ${String(job.hour).padStart(2, '0')}:${String(job.minute).padStart(2, '0')}\nPersistent=true`
      fs.writeFileSync(path.join(unitsDir(), `sentinelle-${job.id}.timer`), `[Unit]\nDescription=sentinelle ${job.id}\n\n[Timer]\n${timer}\n\n[Install]\nWantedBy=timers.target\n`)
    }
    run('systemctl', ['--user', 'daemon-reload'])
    for (const job of jobs(config)) run('systemctl', ['--user', 'enable', '--now', `sentinelle-${job.id}.timer`])
    // Without lingering, user timers stop when the user logs out.
    const user = process.env.USER || os.userInfo().username
    const linger = run('loginctl', ['show-user', user, '-p', 'Linger', '--value']).stdout.trim()
    return linger === 'yes' ? 'systemd' : `systemd (they stop when you log out; to keep them: loginctl enable-linger ${user})`
  }
  if (process.platform === 'linux') {
    const current = run('crontab', ['-l']).stdout.split('\n').filter((l) => !l.includes(CRON_MARK))
    const lines = jobs(config).map((j) => cronLine(j, logDir))
    const r = run('crontab', ['-'], { input: [...current.filter(Boolean), ...lines].join('\n') + '\n' })
    if (r.code !== 0) throw new Error(`crontab: ${r.stderr}`)
    return 'cron'
  }
  throw new Error('No scheduler support on this system: use the GitHub Actions template (templates/github-actions.yml).')
}

export function uninstall(config: Config): void {
  if (process.platform === 'darwin') {
    for (const job of jobs(config)) {
      run('launchctl', ['bootout', `gui/${process.getuid?.()}/${label(config, job.id)}`])
      fs.rmSync(path.join(agentsDir(), `${label(config, job.id)}.plist`), { force: true })
    }
  } else if (process.platform === 'linux' && hasSystemd()) {
    for (const job of jobs(config)) {
      run('systemctl', ['--user', 'disable', '--now', `sentinelle-${job.id}.timer`])
      for (const ext of ['service', 'timer']) fs.rmSync(path.join(unitsDir(), `sentinelle-${job.id}.${ext}`), { force: true })
    }
  } else if (process.platform === 'linux') {
    const kept = run('crontab', ['-l']).stdout.split('\n').filter((l) => l && !l.includes(CRON_MARK))
    run('crontab', ['-'], { input: kept.join('\n') + '\n' })
  }
}

export function status(config: Config): string[] {
  if (process.platform === 'darwin') {
    return jobs(config).map((j) => {
      const r = run('launchctl', ['print', `gui/${process.getuid?.()}/${label(config, j.id)}`])
      if (r.code !== 0) return `${label(config, j.id)}: not installed`
      // The job runs the node it was installed with: a version manager may have removed it since.
      const program = r.stdout.match(/program = (.*)/)?.[1]?.trim()
      if (program && !fs.existsSync(program)) return `✗ ${label(config, j.id)}: ${program} no longer exists → sentinelle schedule install`
      return `${label(config, j.id)}: ${r.stdout.match(/last exit code = (.*)/)?.[0] ?? 'installed'}`
    })
  }
  if (process.platform === 'linux' && hasSystemd()) return [run('systemctl', ['--user', 'list-timers', 'sentinelle-*', '--no-pager']).stdout.trim()]
  if (process.platform === 'linux') return run('crontab', ['-l']).stdout.split('\n').filter((l) => l.includes(CRON_MARK))
  return ['not supported on this system']
}
