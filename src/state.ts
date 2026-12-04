import fs from 'node:fs'
import path from 'node:path'
import type { Item } from './types.ts'

/** { check name: time of its first failure in a row (ms) } */
export type Failures = Record<string, number>

// One key file per project and per check: what was already reported.
// A check's current keys replace its file once the alert went out, so an item
// that disappears and comes back later is reported again (a regression).

export class State {
  dir: string

  constructor(dir: string) {
    this.dir = dir
  }

  projectDir(project: string): string {
    const d = path.join(this.dir, 'projects', project)
    fs.mkdirSync(d, { recursive: true })
    return d
  }

  seen(project: string, check: string): Set<string> {
    const f = path.join(this.projectDir(project), `${check}.keys`)
    return new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [])
  }

  remember(project: string, check: string, keys: string[]): void {
    const f = path.join(this.projectDir(project), `${check}.keys`)
    fs.writeFileSync(f, [...new Set(keys)].sort().join('\n') + (keys.length ? '\n' : ''))
  }

  /** { check: first failure time } of the checks currently failing (see health.js). */
  failures(project: string): Failures {
    const f = path.join(this.projectDir(project), 'failures.json')
    try {
      return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}
    } catch {
      return {}
    }
  }

  setFailures(project: string, failures: Failures): void {
    const f = path.join(this.projectDir(project), 'failures.json')
    if (Object.keys(failures).length) fs.writeFileSync(f, JSON.stringify(failures) + '\n')
    else fs.rmSync(f, { force: true })
  }

  file(project: string, name: string): string {
    return path.join(this.projectDir(project), name)
  }

  log(line: string): void {
    fs.mkdirSync(this.dir, { recursive: true })
    fs.appendFileSync(path.join(this.dir, 'sentinelle.log'), `${new Date().toISOString()} ${line}\n`)
  }

  /** A simple lock so two runs never interleave. Returns a release function, or null if busy. */
  lock(): (() => void) | null {
    fs.mkdirSync(this.dir, { recursive: true })
    const f = path.join(this.dir, 'run.lock')
    try {
      fs.writeFileSync(f, String(process.pid), { flag: 'wx' })
    } catch {
      let pid = 0, age = 0
      try {
        pid = Number(fs.readFileSync(f, 'utf8'))
        age = Date.now() - fs.statSync(f).mtimeMs
      } catch { /* released meanwhile */ }
      // A run never lasts 6 hours: an older lock is stale even if its pid was reused.
      if (pid && alive(pid) && age < 6 * 3600e3) return null
      fs.writeFileSync(f, String(process.pid))
    }
    return () => fs.rmSync(f, { force: true })
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Items whose key was not seen before. */
export const fresh = (items: Item[], seen: Set<string>): Item[] => items.filter((i) => !seen.has(i.key))
