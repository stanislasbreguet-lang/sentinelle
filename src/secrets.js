import { run } from './exec.js'

// Secrets are referenced by name in the config, never stored in it.
// Lookup order: environment variable SENTINELLE_SECRET_<NAME>, then the OS keychain
// (macOS Keychain, or libsecret's secret-tool on Linux).

const envName = (name) => 'SENTINELLE_SECRET_' + name.toUpperCase().replace(/[^A-Z0-9]/g, '_')

export function getSecret(name) {
  if (!name) return ''
  const fromEnv = process.env[envName(name)]
  if (fromEnv) return fromEnv.trim()
  if (process.platform === 'darwin') {
    const r = run('security', ['find-generic-password', '-s', name, '-w'])
    return r.code === 0 ? r.stdout.trim() : ''
  }
  if (process.platform === 'linux') {
    const r = run('secret-tool', ['lookup', 'sentinelle', name])
    return r.code === 0 ? r.stdout.trim() : ''
  }
  return ''
}

export function setSecret(name, value) {
  if (process.platform === 'darwin') {
    // Through `security -i` on stdin: the value never shows in the process list.
    const q = (x) => `"${String(x).replace(/["\\]/g, '\\$&')}"`
    const r = run('security', ['-i'], { input: `add-generic-password -U -s ${q(name)} -a sentinelle -w ${q(value)}\n` })
    if (r.code !== 0) throw new Error(`keychain: ${r.stderr}`)
    return 'macOS Keychain'
  }
  if (process.platform === 'linux') {
    const r = run('secret-tool', ['store', '--label', `sentinelle ${name}`, 'sentinelle', name], { input: value })
    if (r.code !== 0) throw new Error(`secret-tool: ${r.stderr || 'not installed (libsecret-tools)'}`)
    return 'secret-tool'
  }
  throw new Error(`No keychain on this system: set ${envName(name)} in the environment instead.`)
}

export const secretEnvName = envName
