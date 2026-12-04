import fs from 'node:fs'
import path from 'node:path'
import { configPath, expand, isInside } from './paths.ts'
import type { Config, LoadedConfig, Project } from './types.ts'

export const DEFAULTS: Config = {
  language: 'en',
  // Folders a project may be added from. Empty: anywhere.
  roots: [],
  // Never watched, even when asked: folders or project names.
  exclude: [],
  alerts: {
    github: { enabled: true, label: 'sentinelle', publicRepos: false },
    desktop: { enabled: true },
    telegram: { enabled: false, tokenSecret: 'sentinelle-telegram-token', chatSecret: 'sentinelle-telegram-chat' },
    webhook: { enabled: false, url: '' },
  },
  checks: {
    eol: { enabled: true, warnDays: 180 },
    news: { enabled: true, command: 'stackalarm', since: '7d', githubTokenSecret: '' },
    npm: { enabled: true, minSeverity: 'moderate', majors: true, fixPullRequest: true },
    composer: { enabled: true, minSeverity: 'moderate', majors: true, fixPullRequest: true },
    errors: { enabled: true },
  },
  // d1Id is filled by `sentinelle collector deploy`; databaseName defaults to workerName.
  collector: { url: '', d1Id: '', databaseName: '', readSecret: 'sentinelle-collector-read', writeSecret: 'sentinelle-collector-write', workerName: 'sentinelle-collector' },
  schedule: { daily: '08:37', errorsEveryMinutes: 60, label: 'io.github.sentinelle' },
  uptime: { intervalMinutes: 5 },
  stateDir: '',
  projects: [],
}

type Json = Record<string, any>

const isObject = (v: unknown): v is Json => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

/** Deep merge of plain objects; arrays and other values in `over` replace those in `base`. */
export function merge(base: any, over: any): any {
  if (!isObject(base) || !isObject(over)) return over === undefined ? base : over
  const out: Json = { ...base }
  for (const [k, v] of Object.entries(over)) out[k] = merge(base[k], v)
  return out
}

/** Problems in a config read from disk (any shape): [] when it is valid. */
export function validate(config: any): string[] {
  const errors: string[] = []
  const names = new Set<string>()
  for (const [i, p] of (config.projects ?? []).entries()) {
    if (!p.name || !/^[\w.-]+$/.test(p.name)) errors.push(`projects[${i}].name must be letters, digits, . _ -`)
    if (names.has(p.name)) errors.push(`duplicate project name: ${p.name}`)
    names.add(p.name)
    if (!p.path) errors.push(`projects[${i}].path is required`)
    if (p.url && !/^https?:\/\//.test(p.url)) errors.push(`projects[${i}].url must start with http(s)://`)
    if (p.branch && !/^[\w][\w./-]*$/.test(p.branch)) errors.push(`projects[${i}].branch is not a valid branch name`)
  }
  if (!['en', 'fr'].includes(config.language)) errors.push('language must be "en" or "fr"')
  const daily = String(config.schedule?.daily ?? '')
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(daily)) errors.push('schedule.daily must be HH:MM')
  const every = Number(config.schedule?.errorsEveryMinutes)
  if (!Number.isInteger(every) || every < 5 || (60 % every !== 0 && every % 60 !== 0)) {
    errors.push('schedule.errorsEveryMinutes must divide 60 (5, 10, 15, 20, 30) or be a multiple of 60')
  }
  return errors
}

export function load(file: string = configPath()): LoadedConfig {
  if (!fs.existsSync(file)) return { ...structuredClone(DEFAULTS), _file: file, _missing: true }
  let raw
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (err) {
    throw new Error(`Invalid config ${file}: not valid JSON (${(err as Error).message})`)
  }
  const config: Config = merge(structuredClone(DEFAULTS), raw)
  const errors = validate(config)
  if (errors.length) throw new Error(`Invalid config ${file}:\n- ${errors.join('\n- ')}`)
  return { ...config, _file: file }
}

/** What differs from the defaults, so later versions can change a default the user never set. */
function minimal(base: unknown, value: unknown): unknown {
  if (isObject(base) && isObject(value)) {
    const out: Json = {}
    for (const [k, v] of Object.entries(value)) {
      const d = k in base ? minimal(base[k], v) : v
      if (d !== undefined) out[k] = d
    }
    return Object.keys(out).length ? out : undefined
  }
  return JSON.stringify(base) === JSON.stringify(value) ? undefined : value
}

/** Validates, then writes only what differs from the defaults (language and projects always). */
export function save(config: LoadedConfig): string {
  const { _file, _missing, ...full } = config
  const errors = validate(full)
  if (errors.length) throw new Error(`Not saved, invalid config:\n- ${errors.join('\n- ')}`)
  const data = { language: full.language, ...(minimal(DEFAULTS, full) as Json), projects: full.projects }
  const file = _file || configPath()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const real = fs.existsSync(file) ? fs.realpathSync(file) : file
  fs.writeFileSync(real, JSON.stringify(data, null, 2) + '\n')
  return file
}

/** Why a folder or project name may not be watched, or null when it may. */
export function refusal(config: Config, dir: string, name: string): string | null {
  for (const x of config.exclude ?? []) {
    if (x === name) return `"${name}" is excluded in the config`
    if (/[/\\~]/.test(x) && isInside(dir, x)) return `${x} is excluded in the config`
  }
  if ((config.roots ?? []).length && !config.roots.some((r) => isInside(dir, r))) {
    return `only projects under ${config.roots.join(', ')} can be watched (config "roots")`
  }
  return null
}

export const activeProjects = (config: Config, only?: string): Project[] =>
  config.projects.filter((p) => p.enabled !== false && (!only || p.name === only) && !refusal(config, expand(p.path), p.name))
