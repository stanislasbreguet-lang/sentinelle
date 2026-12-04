import fs from 'node:fs'
import path from 'node:path'
import { refusal, save } from '../config.ts'
import { contract, expand } from '../paths.ts'
import { defaultBranch, isRepo, remoteRepo } from '../git.ts'
import type { LoadedConfig, Project } from '../types.ts'

export interface AddOptions {
  url?: string
  name?: string
  branch?: string
  errors?: boolean
}

export function add(config: LoadedConfig, dirArg: string, { url, name, branch, errors = false }: AddOptions = {}): { project: Project; created: boolean } {
  const dir = path.resolve(expand(dirArg))
  if (!fs.existsSync(dir)) throw new Error(`${dir} does not exist`)
  if (!isRepo(dir)) throw new Error(`${dir} is not in a git repository`)
  const projectName = name || path.basename(dir)
  if (!/^[\w.-]+$/.test(projectName)) throw new Error(`"${projectName}" cannot be a project name (letters, digits, . _ -): pass --name <name>`)
  const why = refusal(config, dir, projectName)
  if (why) throw new Error(`Not added: ${why}.`)
  if (url && !/^https?:\/\//.test(url)) throw new Error('--url must start with http(s)://')

  const existing = config.projects.find((p) => path.resolve(expand(p.path)) === dir || p.name === projectName)
  if (existing) {
    existing.enabled = true
    if (url) existing.url = url
    if (errors) existing.errors = true
    if (branch) existing.branch = branch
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
    probes: [],
    stack: [],
  }
  config.projects.push(project)
  save(config)
  return { project, created: true }
}

export function remove(config: LoadedConfig, name: string): Project {
  const p = config.projects.find((x) => x.name === name)
  if (!p) throw new Error(`No project named ${name}`)
  p.enabled = false
  save(config)
  return p
}
