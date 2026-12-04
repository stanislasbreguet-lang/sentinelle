// Shapes shared across sentinelle: the config file, what a check returns, what a check receives.
// Types only: Node strips this file, nothing here runs.

import type { State } from './state.ts'

export type Language = 'en' | 'fr'
export type Severity = 'info' | 'low' | 'moderate' | 'high' | 'critical'

/** One watched project, as stored in the config file. */
export interface Project {
  name: string
  path: string
  /** Production URL: uptime probe and the collector's allowed origin. */
  url?: string
  /** Deployed branch, read on the remote (default: main). */
  branch?: string
  /** GitHub "owner/name" that receives the issue and the fix pull requests. */
  repo?: string
  /** Production errors through the collector. */
  errors?: boolean
  enabled?: boolean
  /** Runtimes and frameworks to check for end of life beyond what the lockfiles show. */
  stack?: { product: string; version: string }[]
  /** Extra URLs `sentinelle uptime` probes besides url. */
  probes?: string[]
}

interface Toggle {
  enabled: boolean
}

export interface DependencyCheckSettings extends Toggle {
  minSeverity: Severity
  majors: boolean
  fixPullRequest: boolean
}

export interface TelegramSettings extends Toggle {
  tokenSecret: string
  chatSecret: string
}

export interface WebhookSettings extends Toggle {
  url: string
}

export interface Config {
  language: Language
  /** Folders a project may be added from. Empty: anywhere. */
  roots: string[]
  /** Never watched, even when asked: folders or project names. */
  exclude: string[]
  alerts: {
    github: Toggle & { label: string; publicRepos: boolean }
    desktop: Toggle
    telegram: TelegramSettings
    webhook: WebhookSettings
  }
  checks: {
    eol: Toggle & { warnDays: number }
    news: Toggle & { command: string; since: string; githubTokenSecret: string }
    npm: DependencyCheckSettings
    composer: DependencyCheckSettings
    errors: Toggle
  }
  collector: { url: string; d1Id: string; databaseName: string; readSecret: string; writeSecret: string; workerName: string }
  schedule: { daily: string; errorsEveryMinutes: number; label: string }
  uptime: { intervalMinutes: number }
  stateDir: string
  projects: Project[]
}

/** A config as load() returns it: where it came from, and whether that file exists. */
export type LoadedConfig = Config & { _file?: string; _missing?: boolean }

export type Section = 'news' | 'audit' | 'eol' | 'major' | 'errors' | 'misc'

/** One finding. Its key decides whether it was already reported. */
export interface Item {
  key: string
  section: Section
  text: string
}

/** Markdown reported as is under a section (security news). */
export interface Block {
  section: Section
  markdown: string
}

/** A runtime or package whose end of life the eol check looks up. */
export interface EolCandidate {
  product?: string
  purl?: string
  version: string
}

/** A lockfile-only fix, pushed as a pull request. */
export interface Fix {
  /** Path in the repository -> new content. */
  files: Record<string, string>
  how: string
  solved: string[]
  changed: string[]
}

/** What a check returns. */
export interface CheckResult {
  items: Item[]
  blocks?: Block[]
  /** Files copied once the alert went out (caches that must only move forward after delivery). */
  pending?: { from: string; to: string }[]
  /** Builds the fix pull request's files, when the check has one (null: nothing compatible). */
  fix?: (() => Fix | null | Promise<Fix | null>) | null
  /** Some lookups failed: what was not seen this time must not come back as new. */
  partial?: boolean
  /** Adds to what was seen instead of replacing it (errors). */
  accumulate?: boolean
  eol?: EolCandidate[]
}

/** A message in the configured language; {name} placeholders take vars.name (missing: empty). */
export type Translate = (key: string, vars?: object) => string

/** What a check receives: the project, and its files read on the deployed branch. */
export interface CheckContext {
  config: Config
  project: Project
  state: State
  t: Translate
  /** Throwaway folder, removed after the project's pass. */
  tmp: string
  /** origin/<branch> */
  ref: string
  /** Project files on the ref (null when absent). */
  files: Record<string, string | null>
  fetch: typeof fetch
  stateDir: string
  read: (file: string) => string | null
  list: (folder: string) => string[]
  warn: (message: string) => void
}

/** Result of a command: code is null when the command is missing. */
export interface CommandResult {
  code: number | null
  stdout: string
  stderr: string
}
