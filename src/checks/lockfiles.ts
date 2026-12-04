// Lockfiles of pnpm, yarn and bun, read without the tool: the production packages (what
// npm audit --omit=dev would see) and the direct dependencies (dev included, for majors and
// end of life). Nothing is installed, no script runs.

type YamlMap = Record<string, unknown>
interface Frame {
  indent: number
  value: YamlMap | unknown[]
  owner?: { map: YamlMap; key: string }
}

/** A locked package. */
export interface Pkg {
  name: string
  version: string
}

/** What readLockfile returns. */
export interface Lockfile {
  manager: 'pnpm' | 'yarn' | 'bun'
  partial: boolean
  packages: Pkg[]
  direct: Pkg[]
}

/** The rest of the project, for yarn workspaces. */
export interface Repo {
  read?: (file: string) => string | null
  list?: (folder: string) => string[]
}

type Deps = Record<string, string>

/**
 * The subset of YAML that pnpm and yarn 2+ write: nested maps by indentation, block lists,
 * quoted or plain scalars. Flow collections stay raw strings, except `{}` and `[]`.
 */
// Returns any: the shape is whatever the YAML holds; each caller types the fields it reads.
export function parseYaml(text: string): any {
  const root: YamlMap = {}
  const stack: Frame[] = [{ indent: -1, value: root }]
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue
    const indent = raw.length - raw.trimStart().length
    const line = raw.trim()
    while (stack.length > 1 && indent <= stack.at(-1)!.indent) stack.pop()
    let parent = stack.at(-1)!
    if (line.startsWith('- ')) {
      if (!Array.isArray(parent.value)) {
        // The list belongs to the last key of the enclosing map, which was opened as a map.
        const owner = parent.owner
        if (!owner) continue
        const list: unknown[] = []
        owner.map[owner.key] = list
        parent.value = list
      }
      parent.value.push(scalar(line.slice(2).trim()))
      continue
    }
    const { key, rest } = splitKey(line)
    if (key === null || Array.isArray(parent.value)) continue
    if (rest === '') {
      const child: YamlMap = {}
      parent.value[key] = child
      stack.push({ indent, value: child, owner: { map: parent.value, key } })
    } else {
      parent.value[key] = scalar(rest)
    }
  }
  return root
}

function splitKey(line: string): { key: null; rest?: undefined } | { key: string; rest: string } {
  let i = 0
  let key: string
  if (line[0] === '"' || line[0] === "'") {
    const end = line.indexOf(line[0], 1)
    if (end < 0) return { key: null }
    key = line.slice(1, end)
    i = end + 1
  } else {
    i = line.search(/:(\s|$)/)
    if (i < 0) return { key: null }
    key = line.slice(0, i)
  }
  if (line[i] !== ':') return { key: null }
  return { key, rest: line.slice(i + 1).trim() }
}

function scalar(s: string): YamlMap | unknown[] | string {
  if (s === '{}') return {}
  if (s === '[]') return []
  if ((s[0] === '"' || s[0] === "'") && s.at(-1) === s[0]) return s.slice(1, -1)
  return s
}

const stripPeers = (v: unknown): string => String(v).replace(/\(.*$/, '')

/** "@scope/name@1.2.3" -> { name, version }. */
function nameAt(spec: string): Pkg | null {
  const at = spec.lastIndexOf('@')
  return at > 0 ? { name: spec.slice(0, at), version: spec.slice(at + 1) } : null
}

const unique = (list: Pkg[]): Pkg[] => [...new Map(list.map((p) => [`${p.name}@${p.version}`, p])).values()]

/** Walks from `roots` through `depsOf(id)`, collecting each reached package once. */
function walk(roots: (string | null)[], depsOf: (id: string) => (string | null)[], toPackage: (id: string) => Pkg | null): Pkg[] {
  const seen = new Set<string>()
  const out: Pkg[] = []
  const queue = [...roots]
  while (queue.length) {
    const id = queue.shift()
    if (id == null || seen.has(id)) continue
    seen.add(id)
    const p = toPackage(id)
    if (p) out.push(p)
    queue.push(...depsOf(id))
  }
  return out
}

/** A dependency in pnpm-lock.yaml: "1.0.0(peer@2)", or { specifier, version } in importers. */
type PnpmSpec = string | { version?: string }
interface PnpmDeps {
  dependencies?: Record<string, PnpmSpec>
  optionalDependencies?: Record<string, PnpmSpec>
  devDependencies?: Record<string, PnpmSpec>
}
interface PnpmLock extends PnpmDeps {
  lockfileVersion?: string
  importers?: Record<string, PnpmDeps>
  snapshots?: Record<string, PnpmDeps>
  packages?: Record<string, PnpmDeps>
}

function pnpm(text: string): Lockfile {
  const lock: PnpmLock = parseYaml(text)
  // pnpm 9 keeps the graph in `snapshots` ("name@1.0.0(peer@2)"); pnpm 6-8 in `packages`
  // ("/name@1.0.0(peer@2)"); pnpm 7 and older (lockfile 5) as "/name/1.0.0_peer@2".
  const graph: Record<string, PnpmDeps> = lock.snapshots ?? lock.packages ?? {}
  const format = lock.snapshots ? 9 : parseFloat(lock.lockfileVersion as string) < 6 ? 5 : 6
  const importers: Record<string, PnpmDeps> = lock.importers ?? { '.': lock }
  const peers = (v: unknown) => (format === 5 ? String(v).replace(/_.*$/, '') : stripPeers(v))
  /** Graph key of a dependency, or null for links, git and tarballs (no registry version to check). */
  const id = (name: string, version: PnpmSpec): string | null => {
    // A version is a string, or { version } in importers.
    const v = String((version as { version?: string })?.version ?? version)
    const bare = peers(v)
    if (format === 5) {
      // An alias names the real package: "/other/1.0.0".
      if (bare.startsWith('/')) return /^\/(@[^/]+\/)?[^/@]+\/\d/.test(bare) ? v : null
      return /^\d/.test(bare) ? `/${name}/${v}` : null
    }
    // An alias ("other@1.0.0", "/other@1.0.0"); the peers suffix has an "@" too, hence `bare`.
    if (bare.includes('@', 1) && !bare.includes(':')) {
      return /@\d[^@]*$/.test(bare) ? (format === 9 ? v.replace(/^\//, '') : `/${v.replace(/^\//, '')}`) : null
    }
    if (!/^\d/.test(bare)) return null
    return format === 9 ? `${name}@${v}` : `/${name}@${v}`
  }
  const toPackage = (key: string): Pkg | null => {
    const k = peers(key).replace(/^\//, '')
    if (format !== 5) return nameAt(k)
    const slash = k.lastIndexOf('/')
    return slash > 0 ? { name: k.slice(0, slash), version: k.slice(slash + 1) } : null
  }
  const prodRoots: string[] = [], direct: Pkg[] = []
  for (const importer of Object.values(importers)) {
    for (const group of ['dependencies', 'optionalDependencies', 'devDependencies'] as const) {
      for (const [name, version] of Object.entries(importer[group] ?? {})) {
        const key = id(name, version)
        if (!key) continue
        if (group !== 'devDependencies') prodRoots.push(key)
        const p = toPackage(key)
        if (p) direct.push(p)
      }
    }
  }
  const depsOf = (key: string) => {
    const node = graph[key] ?? {}
    return Object.entries({ ...(node.dependencies ?? {}), ...(node.optionalDependencies ?? {}) }).map(([n, v]) => id(n, v))
  }
  return { manager: 'pnpm', partial: false, packages: unique(walk(prodRoots, depsOf, toPackage)), direct: unique(direct) }
}

/** "@scope/name@^1.0.0" -> "@scope/name"; an alias "x@npm:@scope/real@^1" -> "@scope/real". */
function descriptorName(descriptor: string): string {
  const npmAlias = descriptor.indexOf('@npm:', 1)
  const target = npmAlias > 0 ? descriptor.slice(npmAlias + 5) : descriptor
  const at = target.indexOf('@', 1)
  const name = at > 0 ? target.slice(0, at) : target
  // yarn 2+ writes "name@npm:1.0.0" for a plain range: the part after "@npm:" is then a range, not a name.
  return /^[\d^~<>=*]/.test(name) || name === '' ? descriptor.slice(0, descriptor.indexOf('@', 1)) : name
}

interface Yarn1Entry {
  version: string | null
  dependencies: Deps
}

/** yarn 1 format: entries "a@^1, a@~1:" with indented `version "x"` and `dependencies:` blocks. */
function parseYarn1(text: string): Map<string, Yarn1Entry> {
  const entries = new Map<string, Yarn1Entry>()
  let entry: Yarn1Entry | null = null, block: string | null = null
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.startsWith('#')) continue
    const indent = raw.length - raw.trimStart().length
    const line = raw.trim()
    if (indent === 0) {
      entry = { version: null, dependencies: {} }
      for (const d of line.replace(/:$/, '').split(/,\s*/)) entries.set(d.replace(/^"|"$/g, ''), entry)
      block = null
    } else if (entry && indent === 2) {
      block = /^(dependencies|optionalDependencies):$/.test(line) ? line.slice(0, -1) : null
      const m = line.match(/^version\s+"?([^"\s]+)"?$/)
      if (m) entry.version = m[1]
    } else if (entry && block && indent === 4) {
      const m = line.match(/^"?([^"\s]+)"?\s+"?([^"]+?)"?$/)
      if (m) entry.dependencies[m[1]] = m[2]
    }
  }
  return entries
}

interface PackageJson {
  dependencies?: Deps
  optionalDependencies?: Deps
  devDependencies?: Deps
  workspaces?: string[] | { packages?: string[] }
}

function manifestRoots(pkgJson: string | null | undefined): { prod: Deps; all: Deps } {
  let pkg: PackageJson = {}
  try { pkg = JSON.parse(pkgJson ?? '{}') } catch { /* unreadable: no roots */ }
  const prod = { ...(pkg.dependencies ?? {}), ...(pkg.optionalDependencies ?? {}) }
  return { prod, all: { ...prod, ...(pkg.devDependencies ?? {}) } }
}

/** Folders of the yarn 1 workspaces: literal paths, and "dir/*" patterns listed through `list`. */
function yarnWorkspaceDirs(pkgJson: string | null | undefined, list?: (folder: string) => string[]): { dirs: string[]; partial: boolean } {
  let pkg: PackageJson = {}
  try { pkg = JSON.parse(pkgJson ?? '{}') } catch { /* unreadable: no workspaces */ }
  const patterns = Array.isArray(pkg.workspaces) ? pkg.workspaces : pkg.workspaces?.packages ?? []
  const dirs: string[] = []
  let partial = false
  for (const pattern of patterns) {
    const p = String(pattern).replace(/\/$/, '')
    if (/^[^*?[{]+\/\*$/.test(p) && list) dirs.push(...list(p.slice(0, -2)).map((d) => `${p.slice(0, -2)}/${d}`))
    else if (!/[*?[{]/.test(p)) dirs.push(p)
    else partial = true
  }
  return { dirs, partial }
}

function yarn1(text: string, pkgJson: string | null | undefined, { read, list }: Repo = {}): Lockfile {
  const entries = parseYarn1(text)
  const manifests = [manifestRoots(pkgJson)]
  const ws = yarnWorkspaceDirs(pkgJson, list)
  let partial = ws.partial
  for (const dir of ws.dirs) {
    const raw = read?.(`${dir}/package.json`) ?? null
    if (raw === null) partial = true
    else manifests.push(manifestRoots(raw))
  }
  const toPackage = (d: string): Pkg | null => {
    const e = entries.get(d)
    return e?.version ? { name: descriptorName(d), version: e.version } : null
  }
  const depsOf = (d: string) => Object.entries(entries.get(d)?.dependencies ?? {}).map(([n, r]) => `${n}@${r}`)
  const roots = (deps: Deps) => Object.entries(deps).map(([n, r]) => `${n}@${r}`)
  // A workspace that cannot be read hides its roots: then every locked package counts.
  const prodRoots = partial ? [...entries.keys()] : manifests.flatMap((m) => roots(m.prod))
  return {
    manager: 'yarn',
    partial,
    packages: unique(walk(prodRoots, depsOf, toPackage)),
    direct: unique(manifests.flatMap((m) => roots(m.all)).map(toPackage).filter(Boolean) as Pkg[]),
  }
}

/** An entry of a yarn 2+ lockfile. */
interface BerryEntry {
  version?: string
  resolution?: string
  dependencies?: Record<string, string>
}

/**
 * yarn 2+: YAML, one entry per resolution, keyed by its descriptors ("a@npm:^1, a@npm:~1").
 * Workspaces are entries too ("name@workspace:."), with dev and production dependencies mixed:
 * each workspace's package.json tells them apart; one that cannot be read counts entirely
 * (better a false alarm than a silent hole).
 */
function yarnBerry(text: string, pkgJson: string | null | undefined, { read }: Repo = {}): Lockfile {
  const lock: Record<string, BerryEntry> = parseYaml(text)
  const entries = new Map<string, BerryEntry>()
  for (const [keys, entry] of Object.entries(lock)) {
    if (keys === '__metadata') continue
    for (const d of keys.split(/,\s*/)) entries.set(d, entry)
  }
  let partial = false
  /** Development-only dependency names of the workspace in `dir`, or null when its package.json cannot be read. */
  const devOf = (dir: string): Set<string> | null => {
    const raw = dir === '.' ? pkgJson : read?.(`${dir}/package.json`) ?? null
    if (raw == null) return null
    const m = manifestRoots(raw)
    return new Set(Object.keys(m.all).filter((n) => !(n in m.prod)))
  }
  const descriptor = (name: string, range: string) => `${name}@${/^[a-z]+:/.test(range) ? range : `npm:${range}`}`
  const isWorkspace = (d: string) => d.includes('@workspace:')
  const toPackage = (d: string): Pkg | null => {
    const e = entries.get(d)
    // A patched package ("x@patch:x@npm%3A1.0.0#…") is the registry package it patches.
    const resolution = String(e?.resolution ?? d).replace(/^.+?@patch:/, '').replace(/%3A/gi, ':').replace(/#.*$/, '')
    if (!e?.version || isWorkspace(d) || !resolution.includes('@npm:')) return null
    return { name: descriptorName(resolution), version: String(e.version) }
  }
  // A workspace reached as a dependency is not walked: its production dependencies are roots already.
  const depsOf = (d: string) => isWorkspace(d) ? [] : Object.entries(entries.get(d)?.dependencies ?? {}).map(([n, r]) => descriptor(n, String(r)))
  const prodRoots: string[] = [], allRoots: string[] = []
  for (const [d, e] of entries) {
    if (!isWorkspace(d)) continue
    const dev = devOf(String(e.resolution ?? d).replace(/^.+?@workspace:/, ''))
    if (!dev) partial = true
    for (const [n, r] of Object.entries(e.dependencies ?? {})) {
      const key = descriptor(n, String(r))
      allRoots.push(key)
      if (!dev?.has(n)) prodRoots.push(key)
    }
  }
  return {
    manager: 'yarn',
    partial,
    packages: unique(walk(prodRoots, depsOf, toPackage)),
    direct: unique(allRoots.map(toPackage).filter(Boolean) as Pkg[]),
  }
}

/** JSON with trailing commas (bun.lock): commas before } or ] are dropped, outside strings only. */
// Returns any, like JSON.parse: the shape is whatever the file holds.
export function parseLooseJson(text: string): any {
  let out = '', inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      out += c
      if (c === '\\') out += text[++i] ?? ''
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
      out += c
    } else if (c === ',' && /^\s*[}\]]/.test(text.slice(i + 1, i + 200))) {
      // trailing comma: dropped
    } else {
      out += c
    }
  }
  return JSON.parse(out)
}

/** ["name@version", registry, { dependencies }, integrity] */
type BunEntry = [spec: string, registry?: string, meta?: { dependencies?: Deps; optionalDependencies?: Deps }, integrity?: string]
interface BunWorkspace {
  name?: string
  dependencies?: Deps
  optionalDependencies?: Deps
  devDependencies?: Deps
}
interface BunLock {
  packages?: Record<string, BunEntry>
  workspaces?: Record<string, BunWorkspace>
}

/**
 * bun.lock: `packages` keyed by install path ("debug", or "debug/ms" when a version is nested),
 * each ["name@version", registry, { dependencies }, integrity]. A dependency resolves like
 * Node does: the nested path first, then each parent, then the top.
 */
function bun(text: string): Lockfile {
  const lock: BunLock = parseLooseJson(text)
  const packages = lock.packages ?? {}
  // "@scope/a/b" is two packages, "@scope/a" then "b": a scope stays with its name.
  const segments = (path: string) => (path ? path.split('/') : []).reduce<string[]>((out, p) => {
    if (out.length && out.at(-1)!.startsWith('@') && !out.at(-1)!.includes('/')) out[out.length - 1] += `/${p}`
    else out.push(p)
    return out
  }, [])
  const resolve = (from: string, name: string): string | null => {
    const parts = segments(from)
    for (let i = parts.length; i >= 0; i--) {
      const key = [...parts.slice(0, i), name].join('/')
      if (packages[key]) return key
    }
    return null
  }
  const toPackage = (key: string): Pkg | null => {
    const p = nameAt(String(packages[key]?.[0] ?? ''))
    return p && /^\d/.test(p.version) ? p : null
  }
  const depsOf = (key: string) => {
    const meta = packages[key]?.[2] ?? {}
    return Object.keys({ ...(meta.dependencies ?? {}), ...(meta.optionalDependencies ?? {}) }).map((n) => resolve(key, n))
  }
  const prodRoots: (string | null)[] = [], allRoots: (string | null)[] = []
  for (const [dir, ws] of Object.entries(lock.workspaces ?? {})) {
    // A workspace's own versions are nested under its name.
    const scope = dir === '' ? '' : ws.name ?? ''
    for (const group of ['dependencies', 'optionalDependencies', 'devDependencies'] as const) {
      for (const n of Object.keys(ws[group] ?? {})) {
        const key = resolve(scope, n)
        allRoots.push(key)
        if (group !== 'devDependencies') prodRoots.push(key)
      }
    }
  }
  return {
    manager: 'bun',
    partial: false,
    packages: unique(walk(prodRoots, depsOf, toPackage)),
    direct: unique((allRoots.filter(Boolean) as string[]).map(toPackage).filter(Boolean) as Pkg[]),
  }
}

/**
 * The lockfile of a pnpm, yarn or bun project, read: { manager, packages, direct, partial },
 * or null when the project has none of them. `files` maps file names to their content;
 * `read(path)` and `list(folder)` reach the rest of the project, for yarn workspaces.
 * `partial`: a workspace could not be read, so its dependencies all counted as production.
 */
export function readLockfile(files: Record<string, string | null | undefined>, repo: Repo = {}): Lockfile | null {
  if (files['pnpm-lock.yaml']) return pnpm(files['pnpm-lock.yaml'])
  if (files['yarn.lock']) {
    const text = files['yarn.lock']
    return /^__metadata:/m.test(text) ? yarnBerry(text, files['package.json'], repo) : yarn1(text, files['package.json'], repo)
  }
  if (files['bun.lock']) return bun(files['bun.lock'])
  return null
}
