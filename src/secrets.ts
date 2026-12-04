import fs from 'node:fs'
import path from 'node:path'
import { run } from './exec.ts'
import { configPath, expand } from './paths.ts'

// Secrets are referenced by name in the config, never stored in it.
// Lookup order: environment variable SENTINELLE_SECRET_<NAME>, then the OS keychain
// (macOS Keychain, or libsecret's secret-tool on Linux), then a private secrets file
// (name=value lines, chmod 600) for machines without a keychain: servers, WSL, containers.
// The scheduled jobs do not inherit the shell's environment: the file is what they read there.

const envName = (name: string): string => 'SENTINELLE_SECRET_' + name.toUpperCase().replace(/[^A-Z0-9]/g, '_')

export const secretsFile = (): string =>
  process.env.SENTINELLE_SECRETS_FILE ? path.resolve(expand(process.env.SENTINELLE_SECRETS_FILE)) : path.join(path.dirname(configPath()), 'secrets.env')

export function readSecretsFile(file: string, name: string): string {
  if (!fs.existsSync(file)) return ''
  if (process.platform !== 'win32' && (fs.statSync(file).mode & 0o077)) {
    throw new Error(`${file} can be read by other users: chmod 600 ${file}`)
  }
  for (const l of fs.readFileSync(file, 'utf8').split('\n')) {
    const i = l.indexOf('=')
    if (i > 0 && l.slice(0, i).trim() === name) return l.slice(i + 1).trim()
  }
  return ''
}

export function writeSecretsFile(file: string, name: string, value: string): void {
  if (/[\n=]/.test(name) || /\n/.test(value)) throw new Error('a secret name or value cannot contain a line break')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const kept = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l && l.slice(0, l.indexOf('=')).trim() !== name) : []
  fs.writeFileSync(file, [...kept, `${name}=${value}`].join('\n') + '\n', { mode: 0o600 })
  fs.chmodSync(file, 0o600)
}

const hasSecretTool = () => process.platform === 'linux' && run('secret-tool', ['--version']).code !== null

export function getSecret(name: string | undefined): string {
  if (!name) return ''
  const fromEnv = process.env[envName(name)]
  if (fromEnv) return fromEnv.trim()
  if (process.platform === 'darwin') {
    const r = run('security', ['find-generic-password', '-s', name, '-w'])
    if (r.code === 0) return r.stdout.trim()
  }
  if (hasSecretTool()) {
    const r = run('secret-tool', ['lookup', 'sentinelle', name])
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim()
  }
  return readSecretsFile(secretsFile(), name)
}

/** Stores a secret where getSecret finds it; returns where. */
export function setSecret(name: string, value: string): string {
  if (process.platform === 'darwin') {
    // Through `security -i` on stdin: the value never shows in the process list.
    const q = (x: string) => `"${String(x).replace(/["\\]/g, '\\$&')}"`
    const r = run('security', ['-i'], { input: `add-generic-password -U -s ${q(name)} -a sentinelle -w ${q(value)}\n` })
    if (r.code !== 0) throw new Error(`keychain: ${r.stderr}`)
    return 'macOS Keychain'
  }
  if (hasSecretTool()) {
    const r = run('secret-tool', ['store', '--label', `sentinelle ${name}`, 'sentinelle', name], { input: value })
    if (r.code === 0) return 'secret-tool'
    // No unlocked keyring (headless session): fall back to the file.
  }
  writeSecretsFile(secretsFile(), name, value)
  return secretsFile()
}
