import fs from 'node:fs'
import path from 'node:path'

// One key file per project and per check: what was already reported.
// A check's current keys replace its file once the alert went out, so an item
// that disappears and comes back later is reported again (a regression).

export class State {
  constructor(dir) {
    this.dir = dir
  }

  projectDir(project) {
    const d = path.join(this.dir, 'projects', project)
    fs.mkdirSync(d, { recursive: true })
    return d
  }

  seen(project, check) {
    const f = path.join(this.projectDir(project), `${check}.keys`)
    return new Set(fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean) : [])
  }

  remember(project, check, keys) {
    const f = path.join(this.projectDir(project), `${check}.keys`)
    fs.writeFileSync(f, [...new Set(keys)].sort().join('\n') + (keys.length ? '\n' : ''))
  }

  /** { check: first failure time } of the checks currently failing (see health.js). */
  failures(project) {
    const f = path.join(this.projectDir(project), 'failures.json')
    try {
      return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}
    } catch {
      return {}
    }
  }

  setFailures(project, failures) {
    const f = path.join(this.projectDir(project), 'failures.json')
    if (Object.keys(failures).length) fs.writeFileSync(f, JSON.stringify(failures) + '\n')
    else fs.rmSync(f, { force: true })
  }

  file(project, name) {
    return path.join(this.projectDir(project), name)
  }

  log(line) {
    fs.mkdirSync(this.dir, { recursive: true })
    fs.appendFileSync(path.join(this.dir, 'sentinelle.log'), `${new Date().toISOString()} ${line}\n`)
  }

  /** A simple lock so two runs never interleave. Returns a release function, or null if busy. */
  lock() {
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

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** Items whose key was not seen before. */
export const fresh = (items, seen) => items.filter((i) => !seen.has(i.key))
