import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { atLeast, major, majorBehind, isStable } from '../src/versions.ts'
import { DEFAULTS, merge, refusal, validate } from '../src/config.ts'
import { matchCycle, status } from '../src/checks/eol.ts'
import { State, fresh } from '../src/state.ts'
import { render } from '../src/run.ts'
import { translator } from '../src/i18n.ts'
import { toItems } from '../src/checks/errors.ts'
import { origins } from '../src/commands/collector.ts'
import { isInside } from '../src/paths.ts'
import type { Config, Item } from '../src/types.ts'

type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? DeepPartial<T[K]> : T[K] }
/** A test value holding only the fields the code under test reads. */
const like = <T,>(value: DeepPartial<T>): T => value as T

test('major: the breaking line, 0.x included', () => {
  assert.equal(major('1.4.2'), '1')
  assert.equal(major('v0.45.2'), '0.45')
  assert.equal(major('nope'), null)
})

test('majorBehind only for a newer breaking line', () => {
  assert.ok(majorBehind('3.4.1', '4.0.0'))
  assert.ok(majorBehind('0.45.2', '0.46.0'))
  assert.ok(!majorBehind('3.4.1', '3.9.0'))
  assert.ok(!majorBehind('4.0.0', '3.9.0'))
})

test('isStable and severity threshold', () => {
  assert.ok(isStable('v2.4.5'))
  assert.ok(!isStable('3.0.0-RC1'))
  assert.ok(atLeast('high', 'moderate'))
  assert.ok(atLeast('medium', 'moderate'))
  assert.ok(!atLeast('low', 'moderate'))
  assert.ok(atLeast(undefined, 'moderate'), 'unknown severity is reported')
})

test('config merge keeps defaults and validate catches mistakes', () => {
  const c = merge(structuredClone(DEFAULTS), { language: 'fr', alerts: { github: { label: 'ops' } } })
  assert.equal(c.alerts.github.label, 'ops')
  assert.equal(c.alerts.github.enabled, true)
  assert.equal(c.checks.npm.minSeverity, 'moderate')
  assert.deepEqual(validate({ ...c, projects: [{ name: 'a', path: '/x' }, { name: 'a', path: '/y' }] }), ['duplicate project name: a'])
  assert.equal(validate({ ...c, language: 'de' }).length, 1)
})

test('refusal: roots and excludes, by folder or by name', () => {
  const c = like<Config>({ roots: ['/home/me/perso'], exclude: ['/home/me/perso/secret', 'private-project'] })
  assert.equal(refusal(c, '/home/me/perso/shop', 'shop'), null)
  assert.match(refusal(c, '/home/me/work/app', 'app') ?? '', /only projects under/)
  assert.match(refusal(c, '/home/me/perso/secret/x', 'x') ?? '', /excluded/)
  assert.match(refusal(c, '/home/me/perso/private-project', 'private-project') ?? '', /excluded/)
  assert.equal(refusal(like<Config>({ roots: [], exclude: [] }), '/anywhere', 'a'), null)
})

test('isInside', () => {
  assert.ok(isInside('/a/b/c', '/a/b'))
  assert.ok(isInside('/a/b', '/a/b'))
  assert.ok(!isInside('/a/bc', '/a/b'))
})

test('matchCycle picks the longest matching release name', () => {
  const releases = [{ name: '5' }, { name: '5.4' }, { name: '6.4' }, { name: '24' }]
  assert.equal(matchCycle(releases, '5.4.31')?.name, '5.4')
  assert.equal(matchCycle(releases, 'v5.3.0')?.name, '5')
  assert.equal(matchCycle(releases, '^24.1')?.name, '24')
  assert.equal(matchCycle(releases, '7.0.0'), null)
})

test('status: eol, ending within the warning window, or nothing', () => {
  const now = Date.parse('2026-11-27')
  assert.equal(status({ name: '24', isEol: true }, 180, now), 'eol')
  assert.equal(status({ name: '24', isEol: false, eolFrom: '2027-02-28' }, 180, now), 'ending')
  assert.equal(status({ name: '24', isEol: false, eolFrom: '2029-04-30' }, 180, now), null)
  assert.equal(status(null, 180, now), null)
})

test('state remembers per check, and fresh keeps only unseen items', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelle-test-'))
  const s = new State(dir)
  assert.equal(s.seen('p', 'npm').size, 0)
  s.remember('p', 'npm', ['b', 'a'])
  assert.deepEqual([...s.seen('p', 'npm')], ['a', 'b'])
  assert.deepEqual(fresh(like<Item[]>([{ key: 'a' }, { key: 'c' }]), s.seen('p', 'npm')), [{ key: 'c' }])
  const release = s.lock()
  assert.ok(release)
  assert.equal(s.lock(), null, 'second lock refused while the first is held')
  release()
  fs.rmSync(dir, { recursive: true })
})

test('render groups items by section in a fixed order', () => {
  const t = translator('en')
  const md = render(t, [
    { key: 'b', section: 'major', text: 'b@2' },
    { key: 'a', section: 'audit', text: 'a (high)' },
  ])
  assert.equal(md, '### Vulnerable dependencies\n\n- a (high)\n\n### New major versions\n\n- b@2\n\n')
})

test('translator falls back to English and fills variables', () => {
  assert.equal(translator('fr')('section.eol'), 'Fins de vie')
  assert.equal(translator('xx')('fix.line', { url: 'u' }), 'Fix pull request: u')
})

test('errors from the collector become items, with backticks neutralised', () => {
  const items = toItems([{ fingerprint: 'abc', type: 'server', message: 'x `y`\nz', page: '/api', count: 2, first_seen: 0, release: 'abcdef123', stack: 'Error\n at f (/srv/app.js:1:1)' }], translator('en'), 'en')
  assert.equal(items[0].key, 'error:abc')
  assert.match(items[0].text, /^`x  y  z` \(server\) on `\/api`, 2 time\(s\)/)
  assert.match(items[0].text, /version abcdef1 — `at f \(\/srv\/app\.js:1:1\)`$/)
})

test('collector origins: enabled projects with errors and a url', () => {
  assert.deepEqual(
    origins(like<Config>({ projects: [
      { name: 'a', url: 'https://a.app/x', errors: true },
      { name: 'b', url: 'https://b.app', errors: false },
      { name: 'c', url: 'https://c.app', errors: true, enabled: false },
    ] })),
    { 'https://a.app': 'a', 'https://www.a.app': 'a' },
  )
  // The www variant is allowed too: a site often redirects from one to the other.
  assert.deepEqual(origins(like<Config>({ projects: [{ name: 'w', url: 'https://www.w.app', errors: true }] })), { 'https://www.w.app': 'w', 'https://w.app': 'w' })
})

test('pinnedVersion: what a constraint pins, nothing for open ranges', async () => {
  const { pinnedVersion } = await import('../src/versions.ts')
  assert.equal(pinnedVersion('^24'), '24')
  assert.equal(pinnedVersion('~8.2'), '8.2')
  assert.equal(pinnedVersion('24.x'), '24')
  assert.equal(pinnedVersion('8.2.*'), '8.2')
  assert.equal(pinnedVersion('v22.1.0\n'), '22.1.0')
  assert.equal(pinnedVersion('>=18'), null)
  assert.equal(pinnedVersion('18 || 20'), null)
  assert.equal(pinnedVersion('lts/iron'), null)
})

test('@mentions from third-party text are neutralised in issues', async () => {
  const { noMentions } = await import('../src/alerts/github.ts')
  assert.equal(noMentions('ping @someone, mail a@b.c, `@code`'), 'ping @​someone, mail a@b.c, `@code`')
})

test('a branch name that could be read as an option is refused', () => {
  const c = merge(structuredClone(DEFAULTS), {})
  assert.equal(validate({ ...c, projects: [{ name: 'a', path: '/x', branch: '--upload-pack=evil' }] }).length, 1)
})

test('matchCycle: a major alone does not match a minor cycle (PHP "^8" is not 8.0)', () => {
  const php = [{ name: '8.4' }, { name: '8.0' }]
  assert.equal(matchCycle(php, '8'), null)
  assert.equal(matchCycle(php, '8.0')?.name, '8.0')
  assert.equal(matchCycle([{ name: '24' }], '24')?.name, '24')
})

test('validate: schedule must be a real time and a usable interval', () => {
  const c = (schedule: object) => merge(structuredClone(DEFAULTS), { schedule })
  assert.deepEqual(validate(c({})), [])
  assert.equal(validate(c({ daily: '8h30' })).length, 1)
  assert.equal(validate(c({ errorsEveryMinutes: 45 })).length, 1)
  assert.deepEqual(validate(c({ errorsEveryMinutes: 120 })), [])
})

test('save: refuses an invalid config and writes only what differs from the defaults', async () => {
  const { save } = await import('../src/config.ts')
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelle-test-')), 'config.json')
  const config = { ...merge(structuredClone(DEFAULTS), { alerts: { github: { label: 'ops' } } }), _file: file }
  save(config)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { language: 'en', alerts: { github: { label: 'ops' } }, projects: [] })
  config.projects.push({ name: 'My App', path: '/x' })
  assert.throws(() => save(config), /Not saved/)
})

test('fix branches: one per ecosystem', async () => {
  const { fixBranch } = await import('../src/run.ts')
  assert.notEqual(fixBranch('npm'), fixBranch('composer'))
})

test('add: guesses the remote branch, takes --branch on an existing project, suggests --name', async () => {
  const { add } = await import('../src/commands/add.ts')
  const { execFileSync } = await import('node:child_process')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelle-test-'))
  const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' })
  // A bare remote with only "master" and no origin/HEAD, as after git init + push.
  const remote = path.join(root, 'remote.git')
  execFileSync('git', ['init', '-q', '--bare', remote])
  const dir = path.join(root, 'app')
  execFileSync('git', ['init', '-q', '-b', 'master', dir])
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x')
  git(dir, 'remote', 'add', 'origin', remote)
  git(dir, 'push', '-q', 'origin', 'master')
  const config = { ...structuredClone(DEFAULTS), _file: path.join(root, 'config.json') }
  assert.equal(add(config, dir).project.branch, 'master')
  assert.equal(add(config, dir, { branch: 'prod' }).project.branch, 'prod')
  const spaced = path.join(root, 'My App')
  execFileSync('git', ['init', '-q', spaced])
  assert.throws(() => add(config, spaced), /--name/)
})

test('add: a subfolder of a repository can be watched (monorepo)', async () => {
  const { add } = await import('../src/commands/add.ts')
  const { execFileSync } = await import('node:child_process')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelle-test-'))
  execFileSync('git', ['init', '-q', root])
  const web = path.join(root, 'apps', 'web')
  fs.mkdirSync(web, { recursive: true })
  const config = { ...structuredClone(DEFAULTS), _file: path.join(root, 'config.json') }
  assert.equal(add(config, web).project.name, 'web')
  assert.throws(() => add(config, os.tmpdir()), /not in a git repository/)
})

test('fitBody: a body over GitHub\'s limit is cut at a line and says where the rest is', async () => {
  const { fitBody } = await import('../src/alerts/github.ts')
  assert.equal(fitBody('short\n', 100, 'MORE'), 'short\n')
  const long = Array.from({ length: 50 }, (_, i) => `- item ${i}`).join('\n')
  const cut = fitBody(long, 120, 'MORE')
  assert.ok(cut.length <= 120)
  assert.ok(cut.endsWith('MORE'))
  assert.match(cut, /^- item 0\n/)
  assert.ok(cut.split('\n').slice(0, -2).every((l) => /^- item \d+$/.test(l)))
})

test('failures: a check failing for more than 48 hours becomes an item, recovery clears it', async () => {
  const { trackFailures, failureItems } = await import('../src/health.ts')
  const t = translator('en')
  const h = 3600e3
  let f = trackFailures({}, { ran: ['npm', 'fetch'], failed: ['fetch'] }, 0)
  assert.deepEqual(failureItems(f, 47 * h, t), [])
  f = trackFailures(f, { ran: ['npm', 'fetch'], failed: ['fetch'] }, 47 * h)
  assert.equal(f.fetch, 0, 'the first failure date is kept')
  const items = failureItems(f, 49 * h, t)
  assert.equal(items.length, 1)
  assert.equal(items[0].key, 'failing:fetch')
  assert.equal(items[0].section, 'misc')
  // A check that did not run this time (errors-only pass) keeps its state.
  assert.equal(trackFailures(f, { ran: ['errors'], failed: [] }, 50 * h).fetch, 0)
  assert.deepEqual(trackFailures(f, { ran: ['fetch'], failed: [] }, 50 * h), {})
  // A check this kind of pass decides on but that did not run (disabled, no lockfile any more) is forgotten.
  const npmDown = trackFailures({}, { ran: ['npm'], failed: ['npm'] }, 0)
  assert.deepEqual(trackFailures(npmDown, { ran: ['fetch'], failed: [], scope: ['fetch', 'npm'] }, h), {})
  assert.deepEqual(trackFailures(npmDown, { ran: ['fetch', 'errors'], failed: [], scope: ['fetch', 'errors'] }, h), npmDown)
})

test('workspaceDirs: only folders inside the project, never a file: link outside it', async () => {
  const { workspaceDirs } = await import('../src/checks/npm.ts')
  const lock = { packages: { '': {}, 'node_modules/a': { link: true }, 'packages/a': {}, '../shared': {}, '/abs': {}, 'packages/a/node_modules/x': {} } }
  assert.deepEqual(workspaceDirs(lock as Parameters<typeof workspaceDirs>[0]), ['packages/a'])
})

test('secrets file: read when there is no keychain, written private, refused when others can read it', async () => {
  const { readSecretsFile, writeSecretsFile } = await import('../src/secrets.ts')
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelle-test-')), 'secrets.env')
  assert.equal(readSecretsFile(file, 'x'), '')
  writeSecretsFile(file, 'sentinelle-collector-write', 'abc')
  writeSecretsFile(file, 'other', 'def')
  writeSecretsFile(file, 'sentinelle-collector-write', 'ghi')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.equal(readSecretsFile(file, 'sentinelle-collector-write'), 'ghi')
  assert.equal(readSecretsFile(file, 'other'), 'def')
  fs.chmodSync(file, 0o644)
  assert.throws(() => readSecretsFile(file, 'other'), /chmod 600/)
})

test('schedule: % is escaped for cron and systemd, paths with spaces are quoted', async () => {
  const { cronLine, systemdService } = await import('../src/commands/schedule.ts')
  const job = { id: 'daily', args: ['run'], hour: 8, minute: 37, env: { PATH: '/a b/%bin' } }
  const line = cronLine(job, '/logs/x%y', '/node dir/node', '/cli/sentinelle.js')
  assert.match(line, /^37 8 \* \* \* /)
  assert.ok(!/[^\\]%/.test(line), line)
  assert.match(line, /'\/node dir\/node'/)
  const unit = systemdService(job, '/node%dir/node', '/cli/sentinelle.js')
  assert.ok(unit.includes('/node%%dir/node') && unit.includes('/a b/%%bin'), unit)
})

test('schedule: the jobs PATH holds node, the tools found and the system folders, nothing else', async () => {
  const { jobPath } = await import('../src/commands/schedule.ts')
  const installed = new Set(['/brew/bin/gh', '/brew/bin/git', '/node/bin/npm', '/php/bin/php'])
  const searched = ['/editor/bin', '/brew/bin', '/php/bin', '/node/bin'].join(path.delimiter)
  const dirs = jobPath(['git', 'gh', 'npm', 'composer', 'php', '/tools/stackalarm'], searched, '/node/bin/node', 'darwin', (f) => installed.has(f)).split(path.delimiter)
  assert.deepEqual(dirs.slice(0, 4), ['/node/bin', '/brew/bin', '/php/bin', '/tools'])
  assert.ok(!dirs.includes('/editor/bin'), 'folders holding none of the tools are left out')
  assert.ok(dirs.includes('/usr/bin') && dirs.includes('/opt/homebrew/bin'))
  assert.equal(new Set(dirs).size, dirs.length, 'no duplicates')
})

test('schedule: macOS jobs do not copy the SSH agent socket, which launchd hands them live', async () => {
  const { jobEnv } = await import('../src/commands/schedule.ts')
  const env = { PATH: '/x', SSH_AUTH_SOCK: '/tmp/agent', SENTINELLE_CONFIG: '/c.json', HOME: '/home/me' }
  assert.deepEqual(Object.keys(jobEnv(env, 'darwin', '/p')).sort(), ['PATH', 'SENTINELLE_CONFIG'])
  assert.equal(jobEnv(env, 'linux', '/p').SSH_AUTH_SOCK, '/tmp/agent')
  assert.equal(jobEnv(env, 'linux', '/p').PATH, '/p')
})

test('config: an unreadable JSON names the file', async () => {
  const { load } = await import('../src/config.ts')
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelle-test-')), 'config.json')
  fs.writeFileSync(file, '{ "language": "en", }')
  assert.throws(() => load(file), (e: Error) => e.message.includes(file) && /JSON/.test(e.message))
})

test('unsupported system: Windows is refused with a way out', async () => {
  const { unsupportedSystem } = await import('../src/cli.ts')
  assert.match(unsupportedSystem('win32') ?? '', /WSL/)
  assert.equal(unsupportedSystem('darwin'), null)
  assert.equal(unsupportedSystem('linux'), null)
})

test('collector: a paid Cloudflare subscription is named, the free plan is not', async () => {
  const { paidPlans } = await import('../src/commands/collector.ts')
  type Answer = Parameters<typeof paidPlans>[0]
  assert.deepEqual(paidPlans({ success: true, result: [] }), [])
  assert.deepEqual(paidPlans({ success: true, result: [{ price: 0, rate_plan: { public_name: 'Free' } }] }), [])
  const paid = { success: true, result: [{ price: 5, state: 'Paid', rate_plan: { public_name: 'Workers Paid' } }] } // fields it does not read are fine
  assert.deepEqual(paidPlans(paid), ['Workers Paid'])
  assert.equal(paidPlans({ success: false, errors: [{ message: 'denied' }] } as Answer), null, 'unknown, not free')
})

test('satisfies: pre-release identifiers compare part by part (beta.10 after beta.5)', async () => {
  const { satisfies } = await import('../src/versions.ts')
  assert.equal(satisfies('1.0.0-beta.10', '<1.0.0-beta.5'), false)
  assert.equal(satisfies('1.0.0-beta.2', '<1.0.0-beta.5'), true)
  assert.equal(satisfies('1.0.0-beta.10', '<1.0.0'), true)
})
