import fs from 'node:fs'
import path from 'node:path'
import { refusal, save } from '../config.js'
import { contract, expand } from '../paths.js'
import { defaultBranch, remoteRepo } from '../git.js'

/** Hosting detected in the project: Vercel project, Cloudflare Worker. */
export function detectHosting(dir) {
  const hosting = {}
  try {
    hosting.vercel = JSON.parse(fs.readFileSync(path.join(dir, '.vercel', 'project.json'), 'utf8')).projectName
  } catch { /* not linked to Vercel */ }
  for (const f of ['wrangler.toml', 'wrangler.jsonc', 'wrangler.json']) {
    const file = path.join(dir, f)
    if (!fs.existsSync(file)) continue
    const txt = fs.readFileSync(file, 'utf8')
    const m = f.endsWith('toml') ? txt.match(/^name\s*=\s*"([^"]+)"/m) : txt.match(/"name"\s*:\s*"([^"]+)"/)
    if (m) hosting.cloudflareWorker = m[1]
    break
  }
  return Object.fromEntries(Object.entries(hosting).filter(([, v]) => v))
}

export function add(config, dirArg, { url, name, branch, errors = false } = {}) {
  const dir = path.resolve(expand(dirArg))
  if (!fs.existsSync(path.join(dir, '.git'))) throw new Error(`${dir} is not a git repository`)
  const projectName = name || path.basename(dir)
  const why = refusal(config, dir, projectName)
  if (why) throw new Error(`Not added: ${why}.`)
  if (url && !/^https?:\/\//.test(url)) throw new Error('--url must start with http(s)://')

  const existing = config.projects.find((p) => path.resolve(expand(p.path)) === dir || p.name === projectName)
  if (existing) {
    existing.enabled = true
    if (url) existing.url = url
    if (errors) existing.errors = true
    save(config)
    return { project: existing, created: false }
  }
  const project = {
    name: projectName,
    path: contract(dir),
    repo: remoteRepo(dir),
    branch: branch || defaultBranch(dir),
    url: url || '',
    enabled: true,
    errors: Boolean(errors),
    hosting: detectHosting(dir),
    probes: [],
    stack: [],
  }
  config.projects.push(project)
  save(config)
  return { project, created: true }
}

export function remove(config, name) {
  const p = config.projects.find((x) => x.name === name)
  if (!p) throw new Error(`No project named ${name}`)
  p.enabled = false
  save(config)
  return p
}
