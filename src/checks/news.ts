import fs from 'node:fs'
import path from 'node:path'
import { run, has } from '../exec.ts'
import { getSecret } from '../secrets.ts'
import { expand } from '../paths.ts'
import type { CheckContext, CheckResult } from '../types.ts'

// Security news through stackalarm (https://github.com/yoanbernabeu/stackalarm), when it
// is installed and the project has a .stackalarm.yaml on its deployed branch. stackalarm
// keeps its own memory of what it already reported (--state); the new state is kept only
// once the alert went out.

export async function check(ctx: CheckContext): Promise<CheckResult> {
  const opts = ctx.config.checks.news
  const command = expand(opts.command)
  if (!has(command)) return { items: [] }
  const profile = ctx.files['.stackalarm.yaml']
  if (!profile) {
    return { items: [{ key: 'news:profile-missing', section: 'misc', text: ctx.t('profile.missing', { ref: ctx.ref }) }] }
  }
  const profileFile = path.join(ctx.tmp, 'stackalarm.yaml')
  fs.writeFileSync(profileFile, profile)
  const kept = ctx.state.file(ctx.project.name, 'news.state')
  const work = path.join(ctx.tmp, 'news.state')
  if (fs.existsSync(kept)) fs.copyFileSync(kept, work)

  // stackalarm only gets a token that is meant for it, never the gh token.
  const token = getSecret(opts.githubTokenSecret)
  const env = { GITHUB_TOKEN: token, GH_TOKEN: '' }
  const r = run(command, ['news', '--profile', profileFile, '--state', work, '--since', opts.since, '--format', 'markdown'], { env, timeout: 300_000 })
  if (r.code !== 0 && r.code !== 2) throw new Error(`stackalarm news failed (${r.code}): ${r.stderr.slice(0, 300)}`)
  const md = r.stdout.trim()
  if (!md || /nothing new/.test(md.split('\n')[0])) return { items: [], pending: fs.existsSync(work) ? [{ from: work, to: kept }] : [] }
  return {
    items: [],
    blocks: [{ section: 'news', markdown: md.replace(/^## .*\n/, '') }],
    pending: [{ from: work, to: kept }],
  }
}
