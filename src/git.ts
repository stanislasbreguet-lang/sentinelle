import fs from 'node:fs'
import path from 'node:path'
import { run, must } from './exec.ts'

// Sentinelle reads the deployed branch (origin/<branch>), never the working copy,
// and never checks anything out: the developer's folder is left untouched.

export function fetchBranch(dir: string, branch: string): boolean {
  return run('git', ['-C', dir, 'fetch', '-q', 'origin', branch]).code === 0
}

export function show(dir: string, ref: string, file: string): string | null {
  // ./ : relative to the project folder, which may be a subfolder of the repository.
  const r = run('git', ['-C', dir, 'show', `${ref}:./${file}`])
  return r.code === 0 ? r.stdout : null
}

/** Subfolders of `folder` (relative to the project folder) on `ref`; [] when it does not exist. */
export function listDir(dir: string, ref: string, folder: string): string[] {
  const r = run('git', ['-C', dir, 'ls-tree', '-d', '--name-only', `${ref}:./${folder}`])
  return r.code === 0 ? r.stdout.split('\n').filter(Boolean) : []
}

/** True when `dir` is a git repository or a folder inside one. */
export function isRepo(dir: string): boolean {
  return run('git', ['-C', dir, 'rev-parse', '--show-toplevel']).code === 0
}

export function remoteRepo(dir: string): string {
  const r = run('git', ['-C', dir, 'remote', 'get-url', 'origin'])
  if (r.code !== 0) return ''
  const m = r.stdout.trim().match(/github\.com[:/](.+?)(\.git)?$/)
  return m ? m[1] : ''
}

export function defaultBranch(dir: string): string {
  const r = run('git', ['-C', dir, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  if (r.code === 0) return r.stdout.trim().replace(/^origin\//, '')
  // origin/HEAD is often unset (repo created with git init, then pushed): take the first
  // remote branch that exists, else the branch checked out.
  for (const b of ['main', 'master']) {
    if (run('git', ['-C', dir, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`]).code === 0) return b
  }
  const cur = run('git', ['-C', dir, 'branch', '--show-current'])
  return (cur.code === 0 && cur.stdout.trim()) || 'main'
}

/**
 * Commits `files` ({ path: content }) on top of `baseRef` with a throwaway index,
 * and force-pushes it to `branch`. Returns 'unchanged' when the remote branch
 * already holds the same tree, else 'pushed'.
 */
export function pushFiles({ dir, baseRef, branch, files, message, tmp }: { dir: string; baseRef: string; branch: string; files: Record<string, string>; message: string; tmp: string }): 'pushed' | 'unchanged' {
  const env = { GIT_INDEX_FILE: path.join(tmp, 'sentinelle-index') }
  const prefix = must('git', ['-C', dir, 'rev-parse', '--show-prefix']).trim()
  must('git', ['-C', dir, 'read-tree', baseRef], { env })
  for (const [name, content] of Object.entries(files)) {
    const blobFile = path.join(tmp, 'blob')
    fs.writeFileSync(blobFile, content)
    const blob = must('git', ['-C', dir, 'hash-object', '-w', blobFile]).trim()
    must('git', ['-C', dir, 'update-index', '--add', '--cacheinfo', `100644,${blob},${prefix}${name}`], { env })
  }
  const tree = must('git', ['-C', dir, 'write-tree'], { env }).trim()
  const remote = run('git', ['-C', dir, 'ls-remote', 'origin', `refs/heads/${branch}`]).stdout.split('\t')[0]
  if (remote && run('git', ['-C', dir, 'fetch', '-q', 'origin', branch]).code === 0) {
    const remoteTree = run('git', ['-C', dir, 'rev-parse', `${remote}^{tree}`]).stdout.trim()
    if (remoteTree === tree) return 'unchanged'
  }
  // A fresh machine may have no git identity: commit-tree would refuse.
  const identity = run('git', ['-C', dir, 'config', 'user.email']).stdout.trim()
    ? {}
    : { GIT_AUTHOR_NAME: 'sentinelle', GIT_AUTHOR_EMAIL: 'sentinelle@localhost', GIT_COMMITTER_NAME: 'sentinelle', GIT_COMMITTER_EMAIL: 'sentinelle@localhost' }
  const commit = must('git', ['-C', dir, 'commit-tree', tree, '-p', baseRef], { input: message, env: identity }).trim()
  must('git', ['-C', dir, 'push', '-qf', 'origin', `${commit}:refs/heads/${branch}`])
  return 'pushed'
}

export function repoVisibility(repo: string): string {
  const r = run('gh', ['repo', 'view', repo, '--json', 'visibility', '--jq', '.visibility'])
  return r.code === 0 ? r.stdout.trim() : ''
}
