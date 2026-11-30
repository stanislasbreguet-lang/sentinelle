import fs from 'node:fs'
import path from 'node:path'
import { run } from '../exec.js'
import { repoVisibility } from '../git.js'

// GitHub through the gh CLI and its own login. One open issue per repo carries the
// label; new items are added as comments. Public repos are refused unless allowed:
// a list of unfixed vulnerabilities is better kept private.

// Advisory titles and news are third-party text: an @name in them must not notify anyone.
export const noMentions = (s) => s.replace(/(^|[^\w`])@(?=[A-Za-z0-9])/g, '$1@\u200b')

// GitHub refuses a body over 65,536 characters; keep a margin.
export const BODY_LIMIT = 60_000

/** The body, cut at a line boundary under `max` characters and followed by `more` when too long. */
export function fitBody(body, max, more) {
  if (body.length <= max) return body
  const room = max - more.length - 1
  const cut = body.slice(0, room)
  return `${cut.slice(0, Math.max(cut.lastIndexOf('\n'), 0))}\n${more}`
}

export function allowed(repo, allowPublic) {
  const v = repoVisibility(repo)
  if (!v) return { ok: false, reason: `cannot read ${repo} with gh` }
  if (v !== 'PRIVATE' && !allowPublic) return { ok: false, reason: `${repo} is ${v.toLowerCase()}: set alerts.github.publicRepos to true to allow it` }
  return { ok: true }
}

function ensureLabel(repo, label) {
  run('gh', ['label', 'create', label, '-R', repo, '--color', 'B60205', '--description', 'Reported by sentinelle'])
}

export function publish({ repo, label, title, body, allowPublic, tmp, more = '…' }) {
  const gate = allowed(repo, allowPublic)
  if (!gate.ok) return gate
  const bodyFile = path.join(tmp, 'issue.md')
  fs.writeFileSync(bodyFile, fitBody(noMentions(body), BODY_LIMIT, more))
  const open = run('gh', ['issue', 'list', '-R', repo, '--label', label, '--state', 'open', '--json', 'number', '--jq', '.[0].number // empty'])
  const number = open.stdout.trim()
  const r = number
    ? run('gh', ['issue', 'comment', number, '-R', repo, '--body-file', bodyFile])
    : (ensureLabel(repo, label), run('gh', ['issue', 'create', '-R', repo, '--label', label, '--title', title, '--body-file', bodyFile]))
  const url = r.stdout.trim()
  return r.code === 0 && url ? { ok: true, url } : { ok: false, reason: r.stderr.trim().slice(0, 300) || 'gh failed' }
}

export function pullRequest({ repo, base, head, label, title, body, tmp }) {
  const existing = run('gh', ['pr', 'list', '-R', repo, '--head', head, '--state', 'open', '--json', 'url', '--jq', '.[0].url // empty']).stdout.trim()
  if (existing) return existing
  ensureLabel(repo, label)
  const bodyFile = path.join(tmp, 'pr.md')
  fs.writeFileSync(bodyFile, noMentions(body))
  const r = run('gh', ['pr', 'create', '-R', repo, '--base', base, '--head', head, '--label', label, '--title', title, '--body-file', bodyFile])
  return r.code === 0 ? r.stdout.trim() : ''
}
