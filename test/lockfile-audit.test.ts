import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { applies, check } from '../src/checks/lockfile-audit.ts'
import { translator } from '../src/i18n.ts'
import type { CheckContext, DependencyCheckSettings } from '../src/types.ts'

type Files = Record<string, string>
type Call = { url: string; body?: string }
// The registry answers these tests need, without the rest of a Response.
const asFetch = (f: (url: string, init?: { body?: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>) => f as unknown as typeof fetch

// The pnpm 9 fixture: lodash 4.17.20, debug 2.6.8 (-> ms 2.0.0), @sindresorhus/is 4.6.0; dev minimist 1.2.0.
const fixture = (dir: string): Files => {
  const base = new URL(`./fixtures/lockfiles/${dir}/`, import.meta.url)
  return Object.fromEntries(fs.readdirSync(base).map((f) => [f, fs.readFileSync(new URL(f, base), 'utf8')]))
}

// Advisories as the npm registry returns them (real ones, trimmed).
const ADVISORIES: Record<string, { url: string; title: string; severity: string; vulnerable_versions: string }[]> = {
  lodash: [
    { url: 'https://github.com/advisories/GHSA-35jh-r3h4-6jhm', title: 'Command Injection in lodash', severity: 'high', vulnerable_versions: '<4.17.21' },
    { url: 'https://github.com/advisories/GHSA-xxxx-only-4-17-23', title: 'Only in a later version', severity: 'high', vulnerable_versions: '=4.17.23' },
  ],
  debug: [
    { url: 'https://github.com/advisories/GHSA-gxpj-cx7g-858c', title: 'Regular Expression Denial of Service in debug', severity: 'low', vulnerable_versions: '<2.6.9' },
    { url: 'https://github.com/advisories/GHSA-9vvw-cc9w-f27h', title: 'debug Inefficient Regular Expression Complexity', severity: 'high', vulnerable_versions: '>= 2.0.0 < 2.6.9 || >=3.0.0 <3.1.0' },
  ],
  minimist: [
    { url: 'https://github.com/advisories/GHSA-xvch-5gv4-984h', title: 'Prototype Pollution in minimist', severity: 'critical', vulnerable_versions: '<1.2.6' },
  ],
}
const LATEST: Record<string, string> = { lodash: '4.17.21', debug: '4.4.0', ms: '2.1.3', minimist: '1.2.8', '@sindresorhus/is': '7.0.1' }

function fakeFetch(calls: Call[] = []) {
  return asFetch(async (url, init = {}) => {
    calls.push({ url, body: init.body })
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body })
    if (url.endsWith('/-/npm/v1/security/advisories/bulk')) {
      const asked = JSON.parse(init.body ?? '{}')
      return json(200, Object.fromEntries(Object.entries(ADVISORIES).filter(([name]) => name in asked)))
    }
    const name = decodeURIComponent(url.replace('https://registry.npmjs.org/', '').replace(/\/latest$/, ''))
    return LATEST[name] ? json(200, { version: LATEST[name] }) : json(404, {})
  })
}

// Only what the check reads.
const context = (files: Files, fetchImpl = fakeFetch(), npm: Partial<DependencyCheckSettings> = {}) => ({
  config: { checks: { npm: { enabled: true, minSeverity: 'moderate', majors: true, fixPullRequest: true, ...npm } } },
  files,
  t: translator('en'),
  fetch: fetchImpl,
  read: () => null,
  list: () => [],
  warn: () => {},
}) as unknown as CheckContext

test('applies to pnpm, yarn and bun projects, not to npm ones', () => {
  assert.equal(applies(context(fixture('pnpm9'))), true)
  assert.equal(applies(context(fixture('yarn1'))), true)
  assert.equal(applies(context(fixture('bun'))), true)
  assert.equal(applies(context({ 'package.json': '{}', 'package-lock.json': '{}', 'pnpm-lock.yaml': '' })), false)
  assert.equal(applies(context({ 'package.json': '{}', 'bun.lockb': 'binary' })), false)
})

test('vulnerable production packages: version ranges and severity threshold applied, dev left out, same keys as npm', async () => {
  const calls: Call[] = []
  const r = await check(context(fixture('pnpm9'), fakeFetch(calls)))
  const audit = r.items.filter((i) => i.section === 'audit').map((i) => i.key).sort()
  assert.deepEqual(audit, [
    'audit:debug:https://github.com/advisories/GHSA-9vvw-cc9w-f27h',
    'audit:lodash:https://github.com/advisories/GHSA-35jh-r3h4-6jhm',
  ])
  const asked = JSON.parse(calls.find((c) => c.url.endsWith('/bulk'))?.body ?? '{}')
  assert.equal('minimist' in asked, false, 'a dev dependency is never sent')
  assert.deepEqual(asked.ms, ['2.0.0'])
})

test('each vulnerability says how to fix it with the project tool', async () => {
  const text = (files: Files) => check(context(files)).then((r) => r.items.find((i) => i.key.startsWith('audit:lodash'))?.text ?? '')
  assert.match(await text(fixture('pnpm9')), /pnpm audit --fix/)
  assert.match(await text(fixture('yarn4')), /yarn up -R lodash/)
  assert.match(await text(fixture('yarn1')), /resolutions/)
  assert.match(await text(fixture('bun')), /overrides/)
})

test('direct dependencies a major behind, end-of-life candidates, and no fix pull request', async () => {
  const r = await check(context(fixture('pnpm9')))
  const majors = r.items.filter((i) => i.section === 'major').map((i) => i.key).sort()
  assert.deepEqual(majors, ['major:@sindresorhus/is@7', 'major:debug@4'])
  assert.ok(r.eol?.some((c) => c.purl === 'pkg:npm/lodash' && c.version === '4.17.20'))
  assert.equal(r.fix, null)
  assert.equal(r.partial, false)
})

test('an unreachable advisory service fails the check instead of reporting nothing', async () => {
  const down = asFetch(async () => ({ ok: false, status: 503, json: async () => ({}) }))
  await assert.rejects(check(context(fixture('pnpm9'), down)), /503/)
})

test('advisory ranges: x-ranges, caret and tilde match, an unreadable range matches too', async () => {
  const keys = async (vulnerable_versions: string) => {
    const fetchImpl = asFetch(async (url) => ({
      ok: true, status: 200,
      json: async () => (url.endsWith('/bulk') ? { lodash: [{ url: 'https://example.invalid/a', title: 't', severity: 'high', vulnerable_versions }] } : {}),
    }))
    const r = await check(context(fixture('pnpm9'), fetchImpl, { majors: false }))
    return r.items.filter((i) => i.section === 'audit').length
  }
  assert.equal(await keys('4.17.x'), 1)
  assert.equal(await keys('^4.0.0'), 1)
  assert.equal(await keys('~4.17.0'), 1)
  assert.equal(await keys('4.x'), 1)
  assert.equal(await keys('^5.0.0'), 0)
  assert.equal(await keys('~4.16.0'), 0)
  assert.equal(await keys('4.16.x'), 0)
  assert.equal(await keys('>=banana'), 1)
})
