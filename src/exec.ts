import { spawnSync } from 'node:child_process'
import type { CommandResult } from './types.ts'

export interface RunOptions {
  cwd?: string
  input?: string
  env?: Record<string, string | undefined>
  timeout?: number
}

/**
 * Runs a command without a shell. Never throws: returns { code, stdout, stderr }.
 * code is null when the command is missing.
 */
export function run(cmd: string, args: string[] = [], { cwd, input, env, timeout = 120_000 }: RunOptions = {}): CommandResult {
  const r = spawnSync(cmd, args, {
    cwd,
    input,
    env: env ? { ...process.env, ...env } : process.env,
    encoding: 'utf8',
    timeout,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (r.error && (r.error as NodeJS.ErrnoException).code === 'ENOENT') return { code: null, stdout: '', stderr: `${cmd}: not found` }
  return { code: r.status, stdout: r.stdout ?? '', stderr: (r.stderr ?? '') + (r.error ? String(r.error) : '') }
}

export const has = (cmd: string): boolean => run(cmd, ['--version'], { timeout: 20_000 }).code !== null

/** Runs a command and returns stdout, or throws with stderr. */
export function must(cmd: string, args: string[], opts?: RunOptions): string {
  const r = run(cmd, args, opts)
  if (r.code !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.code}): ${r.stderr.trim().slice(0, 500)}`)
  return r.stdout
}
