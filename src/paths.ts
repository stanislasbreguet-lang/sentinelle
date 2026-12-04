import os from 'node:os'
import path from 'node:path'

export const home = () => process.env.HOME || os.homedir()

// The typeof check stays: config values come from JSON and validate() does not type every field.
export const expand = (p: string): string => (typeof p === 'string' && p.startsWith('~') ? path.join(home(), p.slice(1)) : p)

export const contract = (p: string): string => (p.startsWith(home() + path.sep) ? '~' + p.slice(home().length) : p)

const isWindows = () => process.platform === 'win32'

export function configPath() {
  if (process.env.SENTINELLE_CONFIG) return path.resolve(expand(process.env.SENTINELLE_CONFIG))
  if (isWindows()) return path.join(process.env.APPDATA || path.join(home(), 'AppData', 'Roaming'), 'sentinelle', 'config.json')
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home(), '.config'), 'sentinelle', 'config.json')
}

export function stateDir(config: { stateDir?: string } = {}): string {
  if (process.env.SENTINELLE_STATE) return path.resolve(expand(process.env.SENTINELLE_STATE))
  if (config.stateDir) return path.resolve(expand(config.stateDir))
  if (isWindows()) return path.join(process.env.LOCALAPPDATA || path.join(home(), 'AppData', 'Local'), 'sentinelle')
  return path.join(process.env.XDG_STATE_HOME || path.join(home(), '.local', 'state'), 'sentinelle')
}

/** True when `child` is `parent` or inside it. */
export function isInside(child: string, parent: string): boolean {
  const rel = path.relative(path.resolve(expand(parent)), path.resolve(expand(child)))
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}
