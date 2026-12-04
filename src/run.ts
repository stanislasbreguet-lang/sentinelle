import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { activeProjects } from './config.ts'
import { expand, stateDir } from './paths.ts'
import { State, fresh } from './state.ts'
import { translator } from './i18n.ts'
import { fetchBranch, listDir, show, pushFiles } from './git.ts'
import * as npm from './checks/npm.ts'
import * as composer from './checks/composer.ts'
import * as lockfileAudit from './checks/lockfile-audit.ts'
import * as eol from './checks/eol.ts'
import * as news from './checks/news.ts'
import * as errors from './checks/errors.ts'
import * as github from './alerts/github.ts'
import { failureItems, trackFailures } from './health.ts'
import { desktop, telegram, webhook } from './alerts/channels.ts'
import type { Block, CheckContext, CheckResult, Config, EolCandidate, Item, Project, Section, Translate } from './types.ts'

export type Mode = 'all' | 'errors'
/** Where a pass writes what it finds: console, or a capture in tests. */
export type Output = Pick<Console, 'log' | 'error'>
type NamedResult = CheckResult & { name: string }

export interface RunOptions {
  mode?: Mode
  only?: string
  dryRun?: boolean
  injectTest?: boolean
  baseline?: boolean
  out?: Output
  fetchImpl?: typeof fetch
}

const PROJECT_FILES = ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'composer.json', 'composer.lock', '.nvmrc', '.node-version', '.stackalarm.yaml']
const SECTIONS: Section[] = ['news', 'audit', 'eol', 'major', 'errors', 'misc']
// One branch per ecosystem (sentinelle/fix-npm, sentinelle/fix-composer): fixes never overwrite each other.
export const fixBranch = (check: string): string => `sentinelle/fix-${check}`

/**
 * One pass over the configured projects.
 *   mode: 'all' (daily checks + errors), 'errors' (errors only)
 *   dryRun: print what would be reported, publish and remember nothing
 *   injectTest: add a fake item, to test the whole chain
 *   baseline: remember everything found as already reported, send nothing (first adoption)
 */
export async function runAll(config: Config, { mode = 'all', only, dryRun = false, injectTest = false, baseline = false, out = console, fetchImpl = fetch }: RunOptions = {}): Promise<number> {
  const state = new State(stateDir(config))
  const release = dryRun ? () => {} : state.lock()
  if (!release) {
    state.log(`run already in progress, skipped (${mode})`)
    return 0
  }
  let failures = 0
  try {
    state.log(`start (${mode}${dryRun ? ', dry run' : ''})`)
    for (const project of activeProjects(config, only)) {
      try {
        await runProject({ config, project, state, mode, dryRun, injectTest, baseline, out, fetchImpl })
      } catch (err) {
        failures++
        const message = (err as Error).message
        state.log(`${project.name}: ${message}`)
        out.error(`${project.name}: ${message}`)
        if (!dryRun && config.alerts.desktop.enabled) desktop(`sentinelle: ${project.name}`, message.slice(0, 200))
      }
    }
    state.log(`end (${mode}, ${failures} failure(s))`)
  } finally {
    release()
  }
  return failures
}

export async function runProject({ config, project, state, mode, dryRun, injectTest, baseline = false, out, fetchImpl }: {
  config: Config
  project: Project
  state: State
  mode: Mode
  dryRun: boolean
  injectTest: boolean
  baseline?: boolean
  out: Output
  fetchImpl: typeof fetch
}): Promise<void> {
  const t = translator(config.language)
  const dir = expand(project.path)
  const branch = project.branch || 'main'
  const ref = `origin/${branch}`
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelle-'))
  try {
    const fetched = fetchBranch(dir, branch)
    if (!fetched) state.log(`${project.name}: fetch failed, using the last fetched ${ref}`)
    const files = Object.fromEntries(PROJECT_FILES.map((f) => [f, show(dir, ref, f)]))
    const ctx: CheckContext = {
      config, project, state, t, tmp, ref, files, fetch: fetchImpl, stateDir: state.dir,
      read: (file: string) => show(dir, ref, file),
      list: (folder: string) => listDir(dir, ref, folder),
      warn: (m: string) => { state.log(`${project.name}: ${m}`); out.error(`${project.name}: ${m}`) },
    }
    // Nothing to read on the ref usually means a wrong branch: say it instead of a silent "nothing new".
    if (mode === 'all' && !files['package.json'] && !files['composer.json']) {
      ctx.warn(fetched
        ? `no package.json or composer.json on ${ref}; if that is the wrong branch: sentinelle add ${project.path} --branch <name>`
        : `cannot read ${ref}: git fetch failed (no "origin" remote, no network, or no access)`)
    }

    // Each check: { name, items, blocks?, pending?, fix? }. A check that throws is reported
    // and keeps its previous state, so its items come back on the next successful run.
    const results: NamedResult[] = []
    const ran = ['fetch'], failed: string[] = fetched ? [] : ['fetch']
    const attempt = async (name: string, fn: () => Promise<CheckResult>) => {
      ran.push(name)
      try {
        results.push({ name, ...(await fn()) })
      } catch (err) {
        failed.push(name)
        ctx.warn(`${name}: ${(err as Error).message}`)
      }
    }
    if (mode === 'all') {
      const candidates: EolCandidate[] = []
      const node = npm.nodeRuntime(files)
      if (node) candidates.push(node)
      const other = npm.unsupportedLockfile(files)
      if (other) ctx.warn(`${other}: binary lockfile, dependencies not checked (Node end of life still is); bun 1.2 and later convert it: bun install --save-text-lockfile --frozen-lockfile --lockfile-only`)
      // pnpm, yarn and bun run as the npm check, with the same keys and settings.
      if (config.checks.npm.enabled && npm.applies(ctx)) await attempt('npm', async () => { const r = await npm.check(ctx); candidates.push(...(r.eol ?? [])); return r })
      else if (config.checks.npm.enabled && lockfileAudit.applies(ctx)) await attempt('npm', async () => { const r = await lockfileAudit.check(ctx); candidates.push(...(r.eol ?? [])); return r })
      if (config.checks.composer.enabled && composer.applies(ctx)) await attempt('composer', async () => { const r = await composer.check(ctx); candidates.push(...(r.eol ?? [])); return r })
      if (config.checks.eol.enabled) await attempt('eol', () => eol.check(ctx, candidates))
      if (config.checks.news.enabled) await attempt('news', () => news.check(ctx))
      // Always present, so its key is cleared after an injection and the next one fires again.
      results.push({ name: 'test', items: injectTest ? [{ key: 'test:injection', section: 'misc', text: t('test.item') }] : [] })
    }
    if (config.checks.errors.enabled && errors.applies(ctx)) await attempt('errors', () => errors.check(ctx))

    // Always present, like 'test': a check that recovers clears its key, so a new failure is reported again.
    const scope: string[] = mode === 'all' ? ['fetch', 'npm', 'composer', 'eol', 'news', 'errors'] : ['fetch', 'errors']
    const failures = trackFailures(state.failures(project.name), { ran, failed, scope }, Date.now())
    if (!dryRun) state.setFailures(project.name, failures)
    results.push({ name: 'health', items: failureItems(failures, Date.now(), t) })

    const news_ = results.map((r) => ({ ...r, fresh: fresh(r.items, state.seen(project.name, r.name)) }))
    const newItems = news_.flatMap((r) => r.fresh)
    const blocks = news_.flatMap((r) => r.blocks ?? [])
    // A partial check (some lookups failed) or an accumulating one (errors) adds to what was
    // seen instead of replacing it: an item it could not see this time must not come back as new.
    const remember = () => {
      for (const r of news_) {
        const keys = r.items.map((i) => i.key)
        state.remember(project.name, r.name, r.partial || r.accumulate ? [...state.seen(project.name, r.name), ...keys] : keys)
        for (const p of r.pending ?? []) if (fs.existsSync(p.from)) fs.copyFileSync(p.from, p.to)
      }
    }

    if (baseline && !dryRun) {
      remember()
      state.log(`${project.name}: baseline, ${newItems.length} item(s) recorded as already reported`)
      out.log(`${project.name}: ${newItems.length} item(s) recorded as already reported`)
      return
    }

    if (!newItems.length && !blocks.length) {
      if (dryRun) out.log(`== ${project.name}: nothing new`)
      else remember()
      state.log(`${project.name}: nothing new`)
      return
    }

    let body = render(t, newItems, blocks)

    // A new vulnerability with a compatible fix: prepare the fix pull request.
    const fixable = news_.filter((r) => r.fix && r.fresh.some((i) => i.section === 'audit'))
    for (const r of fixable) {
      try {
        const line = await fixPullRequest({ ctx, check: r, dir, branch, dryRun })
        if (line) body += `\n${line}\n`
      } catch (err) {
        // A fix that cannot be pushed must never hold the alert back.
        ctx.warn(`fix pull request: ${(err as Error).message}`)
      }
    }
    body += `\n---\n${t('issue.footer', { date: new Date().toLocaleString(config.language === 'fr' ? 'fr-FR' : 'en-GB') })}\n`

    if (dryRun) {
      out.log(`== ${project.name}: would report to ${project.repo || '(no repo)'}\n${body}`)
      return
    }

    // The full report always lands on disk: a channel that only carries a summary
    // (desktop, or GitHub refused for a public repo) still leaves the details somewhere.
    const reportFile = path.join(state.dir, 'projects', project.name, 'last-report.md')
    fs.mkdirSync(path.dirname(reportFile), { recursive: true })
    fs.writeFileSync(reportFile, body)

    const sections = [...new Set([...newItems.map((i) => i.section), ...blocks.map((b) => b.section)])].map((s) => t(`section.${s}`))
    const summary = t('notify.new', { n: newItems.length + blocks.length, sections: sections.join(', ') })
    // Delivered as soon as one channel succeeds: the items are then remembered, so no channel
    // repeats them. A GitHub refusal (public repo, gh logged out) is logged, not retried forever.
    const sent: string[] = []
    let link = ''
    const gh = config.alerts.github
    if (gh.enabled && project.repo) {
      const r = github.publish({ repo: project.repo, label: gh.label, title: t('issue.title'), body, allowPublic: gh.publicRepos, tmp, more: t('issue.truncated', { file: reportFile }) })
      if (r.ok) { sent.push('github'); link = r.url ?? '' } else ctx.warn(`GitHub: ${r.reason}`)
    }
    if (config.alerts.desktop.enabled && desktop(`sentinelle: ${project.name}`, `${summary} (${link ? t('notify.issue') : t('notify.report', { file: reportFile })})`)) sent.push('desktop')
    if (config.alerts.telegram.enabled && (await telegram(config.alerts.telegram, `🔔 ${project.name}: ${summary}${link ? `\n${link}` : ''}`, fetchImpl))) sent.push('telegram')
    if (config.alerts.webhook.enabled && (await webhook(config.alerts.webhook, { project: project.name, text: `${project.name}: ${summary}${link ? ` ${link}` : ''}`, url: link, items: newItems }, fetchImpl))) sent.push('webhook')
    const delivered = sent.length > 0

    if (delivered) {
      remember()
      state.log(`${project.name}: reported (${sent.join(', ')})${link ? `, ${link}` : ''}`)
    } else {
      // State is kept: the same items are tried again on the next run.
      state.log(`${project.name}: not delivered, state kept`)
      throw new Error('new items found but no alert could be delivered')
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

export function render(t: Translate, items: Item[], blocks: Block[] = []): string {
  let md = ''
  for (const section of SECTIONS) {
    const own = items.filter((i) => i.section === section)
    const block = blocks.filter((b) => b.section === section)
    if (!own.length && !block.length) continue
    md += `### ${t(`section.${section}`)}\n\n`
    for (const b of block) md += `${b.markdown.trim()}\n\n`
    for (const i of own) md += `- ${i.text}\n`
    if (own.length) md += '\n'
  }
  return md
}

async function fixPullRequest({ ctx, check, dir, branch, dryRun }: { ctx: CheckContext; check: NamedResult; dir: string; branch: string; dryRun: boolean }): Promise<string> {
  const fix = await check.fix?.()
  if (!fix) return ''
  const { t, project, config, tmp } = ctx
  const head = fixBranch(check.name)
  if (dryRun) return `${t('fix.line', { url: `(dry run) ${head}` })}\n${fix.changed.join('\n')}`
  if (!project.repo) return ''
  const gate = github.allowed(project.repo, config.alerts.github.publicRepos)
  if (!gate.ok) return ''
  const status = pushFiles({ dir, baseRef: ctx.ref, branch: head, files: fix.files, message: `${t('fix.title')}\n\n${fix.solved.join('\n')}\n`, tmp })
  const url = github.pullRequest({
    repo: project.repo, base: branch, head, label: config.alerts.github.label,
    title: t('fix.title'),
    body: t('fix.body', { how: fix.how, solved: fix.solved.join('\n'), changed: fix.changed.join('\n') }),
    tmp,
  })
  ctx.state.log(`${project.name}: fix ${status}${url ? `, ${url}` : ''}`)
  return url ? t('fix.line', { url }) : ''
}
