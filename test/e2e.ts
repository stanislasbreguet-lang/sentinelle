// End-to-end run on two throwaway projects with real vulnerabilities, a local bare
// "origin" and a fake gh. Uses the network (npm registry, Packagist, endoflife.date).
//   npm run test:e2e
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../bin/sentinelle.ts', import.meta.url))
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinelle-e2e-'))
const sh = (cmd: string, args: string[], cwd?: string): string => execFileSync(cmd, args, { cwd, stdio: 'pipe', encoding: 'utf8' })
let ok = 0
const check = (label: string, cond: boolean) => { assert.ok(cond, label); ok++; console.log(`  ok  ${label}`) }

function project(name: string, setup: (dir: string) => void): { dir: string; origin: string } {
  const dir = path.join(T, name)
  const origin = path.join(T, `${name}.git`)
  sh('git', ['init', '-q', '--bare', origin])
  fs.mkdirSync(dir)
  sh('git', ['init', '-q', '-b', 'main'], dir)
  sh('git', ['config', 'user.email', 'e2e@example.invalid'], dir)
  sh('git', ['config', 'user.name', 'e2e'], dir)
  setup(dir)
  sh('git', ['add', '-A'], dir)
  sh('git', ['commit', '-qm', 'init'], dir)
  sh('git', ['remote', 'add', 'origin', origin], dir)
  sh('git', ['push', '-q', 'origin', 'main'], dir)
  return { dir, origin }
}

const npmApp = project('npmapp', (dir: string) => {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'npmapp', private: true }))
  sh('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', 'd3-color@^3.0.1', 'chalk@^4.1.2'], dir)
  // Pin the vulnerable 3.0.1 inside the ^3.0.1 range.
  sh('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', 'd3-color@3.0.1'], dir)
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  pkg.dependencies['d3-color'] = '^3.0.1'
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkg, null, 2))
  fs.writeFileSync(path.join(dir, '.nvmrc'), '18\n')
})

const phpApp = project('phpapp', (dir: string) => {
  fs.writeFileSync(path.join(dir, 'composer.json'), JSON.stringify({ name: 'e2e/phpapp', require: { php: '^8.0' }, config: { audit: { 'block-insecure': false } } }))
  sh('composer', ['require', '--no-install', '--no-interaction', '--no-scripts', '--no-plugins', '-q', 'guzzlehttp/psr7:2.4.4'], dir)
  const c = JSON.parse(fs.readFileSync(path.join(dir, 'composer.json'), 'utf8'))
  c.require['guzzlehttp/psr7'] = '^2.4.4'
  fs.writeFileSync(path.join(dir, 'composer.json'), JSON.stringify(c, null, 2))
  sh('composer', ['update', '--lock', '--no-install', '--no-interaction', '-q'], dir)
})

// pnpm: a real lockfile with a vulnerable d3-color, read without pnpm; Node end of life checked too.
const pnpmApp = project('pnpmapp', (dir: string) => {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'pnpmapp', private: true, dependencies: { 'd3-color': '3.0.1' } }))
  fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      d3-color:
        specifier: 3.0.1
        version: 3.0.1

packages:

  d3-color@3.0.1:
    resolution: {integrity: sha512-6/SlHkDOBLyQSJ1j1Ghs82OIUXpKWlR0hCsw0XrLSQhuUPuCSmLQ1QPH98vpnQxMUQM2/gfAkUEWsupVpd9JGw==}
    engines: {node: '>=12'}

snapshots:

  d3-color@3.0.1: {}
`)
  fs.writeFileSync(path.join(dir, '.nvmrc'), '16\n')
})

// bun's old binary lockfile: not readable, must say so.
const bunApp = project('bunapp', (dir: string) => {
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'bunapp', private: true, dependencies: { 'd3-color': '3.0.1' } }))
  fs.writeFileSync(path.join(dir, 'bun.lockb'), Buffer.from([0x23, 0x21, 0x2f, 0x75, 0x00, 0x01]))
})

// npm workspaces, watched from a subfolder of the repository: the vulnerable dependency lives in a workspace.
const mono = project('mono', (dir: string) => {
  const web = path.join(dir, 'apps', 'web')
  fs.mkdirSync(path.join(web, 'packages', 'a'), { recursive: true })
  fs.writeFileSync(path.join(web, 'package.json'), JSON.stringify({ name: 'web', private: true, workspaces: ['packages/*'] }))
  fs.writeFileSync(path.join(web, 'packages', 'a', 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { 'd3-color': '3.0.1' } }))
  sh('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'], web)
  const a = path.join(web, 'packages', 'a', 'package.json')
  fs.writeFileSync(a, JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { 'd3-color': '^3.0.1' } }))
})

// Fake gh: logs every call and every body it is given, answers like a private repo.
const bin = path.join(T, 'bin')
fs.mkdirSync(bin)
const ghLog = path.join(T, 'gh.log')
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/bash
echo "$*" >> "${ghLog}"; echo "$*" >> "\${GH_ALL}"
for a in "$@"; do [ "\${prev:-}" = --body-file ] && cat "$a" >> "${ghLog}.bodies"; prev=$a; done
case "$1 $2" in
  "repo view") echo PRIVATE;;
  "issue list") grep -q "^issue create -R $4 " "\${GH_ALL}" 2>/dev/null && echo 1;;
  "issue create") echo https://example.invalid/issues/1;;
  "issue comment") echo https://example.invalid/issues/1#c;;
  "pr list") grep -q "^pr create.*$4" "${ghLog}" 2>/dev/null && echo https://example.invalid/pull/2;;
  "pr create") echo https://example.invalid/pull/2;;
esac
`, { mode: 0o755 })

const configFile = path.join(T, 'config.json')
fs.writeFileSync(configFile, JSON.stringify({
  language: 'en',
  alerts: { desktop: { enabled: false } },
  // Security news depend on stackalarm being installed: off, so every machine gets the same result.
  checks: { news: { enabled: false } },
  projects: [
    { name: 'npmapp', path: npmApp.dir, repo: 'me/npmapp', branch: 'main' },
    { name: 'phpapp', path: phpApp.dir, repo: 'me/phpapp', branch: 'main' },
    { name: 'pnpmapp', path: pnpmApp.dir, repo: 'me/pnpmapp', branch: 'main' },
    { name: 'bunapp', path: bunApp.dir, repo: 'me/bunapp', branch: 'main' },
    { name: 'mono', path: path.join(mono.dir, 'apps', 'web'), repo: 'me/mono', branch: 'main' },
  ],
}))
const env = { ...process.env, GH_ALL: path.join(T, 'gh-all.log'), PATH: `${bin}:${process.env.PATH}`, SENTINELLE_CONFIG: configFile, SENTINELLE_STATE: path.join(T, 'state') }
const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', timeout: 600_000 })
const ghCalls = () => (fs.existsSync(ghLog) ? fs.readFileSync(ghLog, 'utf8') : '')
const branches = (origin: string) => sh('git', ['branch', '--list'], origin)

try {
  console.log('1. dry run: nothing published')
  let r = cli('run', '--dry-run')
  const out = r.stdout + r.stderr
  if (process.env.E2E_VERBOSE) console.log(out)
  check('npm vulnerability d3-color reported', /d3-color \(high\)/.test(out))
  check('composer vulnerability guzzlehttp/psr7 reported', /guzzlehttp\/psr7/.test(out))
  check('chalk one major behind', /chalk: 4\.\d+\.\d+ locked, \d+\.\d+\.\d+ released/.test(out))
  check('Node.js 18 end of life (from .nvmrc)', /Node\.js 18: end of life since/.test(out))
  check('PHP 8.0 end of life (from composer.json)', /PHP 8\.0: end of life since/.test(out))
  check('fix announced for the three projects', (out.match(/\(dry run\) sentinelle\/fix-(npm|composer)/g) ?? []).length === 3)
  check('pnpm: vulnerability read from the lockfile, with the pnpm fix', /== pnpmapp[\s\S]*d3-color \(high\)[^\n]*pnpm audit --fix/.test(out))
  check('pnpm: Node.js 16 end of life checked', /pnpmapp[\s\S]*Node\.js 16: end of life since/.test(out))
  check('bun.lockb: says it cannot be read', /bunapp: bun\.lockb: binary lockfile/.test(out))
  check('workspace vulnerability reported in the monorepo', /== mono[\s\S]*d3-color \(high\)/.test(out))
  check('no gh write', !/create|comment/.test(ghCalls()))
  check('no branch pushed', !branches(npmApp.origin).includes('sentinelle/') && !branches(phpApp.origin).includes('sentinelle/'))

  console.log('2. real run')
  r = cli('run')
  check(`exit code 0 (${r.stderr.trim().slice(0, 200)})`, r.status === 0)
  const npmLock = JSON.parse(sh('git', ['show', 'sentinelle/fix-npm:package-lock.json'], npmApp.origin))
  check('npm fix branch locks d3-color 3.1+', npmLock.packages['node_modules/d3-color'].version.startsWith('3.1'))
  const phpLock = JSON.parse(sh('git', ['show', 'sentinelle/fix-composer:composer.lock'], phpApp.origin))
  const psr7 = phpLock.packages.find((p: { name: string }) => p.name === 'guzzlehttp/psr7').version
  check(`composer fix branch locks psr7 >= 2.4.5 (${psr7})`, /^2\.(4\.([5-9]|\d\d)|[5-9]|\d\d)/.test(psr7))
  check('the fix only touches lockfiles', sh('git', ['diff', '--name-only', 'main', 'sentinelle/fix-composer'], phpApp.origin).trim() === 'composer.lock')
  check('working copies untouched', sh('git', ['status', '--porcelain'], npmApp.dir) === '' && sh('git', ['branch', '--show-current'], npmApp.dir).trim() === 'main')
  const monoLock = JSON.parse(sh('git', ['show', 'sentinelle/fix-npm:apps/web/package-lock.json'], mono.origin))
  check('monorepo fix keeps the workspaces and locks d3-color 3.1+', Boolean(monoLock.packages['packages/a']) && monoLock.packages['node_modules/d3-color'].version.startsWith('3.1'))
  check('monorepo fix only touches the lockfile', sh('git', ['diff', '--name-only', 'main', 'sentinelle/fix-npm'], mono.origin).trim() === 'apps/web/package-lock.json')
  check('three fix pull requests opened', (ghCalls().match(/^pr create/gm) ?? []).length === 3)
  check('four issues opened, none for the project with nothing to report', (ghCalls().match(/^issue create/gm) ?? []).length === 4 && !/^issue create -R me\/bunapp /m.test(ghCalls()))
  check('the issue links the fix pull request', fs.readFileSync(`${ghLog}.bodies`, 'utf8').includes('Fix pull request: https://example.invalid/pull/2'))

  console.log('3. second run: nothing new')
  fs.writeFileSync(ghLog, '')
  r = cli('run')
  check('no issue, no comment, no pull request', r.status === 0 && !/create|comment/.test(ghCalls()))

  console.log('4. injected test item: reported once')
  r = cli('run', 'npmapp', '--inject-test')
  check('one comment', (ghCalls().match(/^issue comment/gm) ?? []).length === 1)
  fs.writeFileSync(ghLog, '')
  cli('run', 'npmapp')
  check('then silence', !/comment|create/.test(ghCalls()))

  console.log('5. baseline on a fresh state: nothing sent, then silence')
  const fresh = { ...env, SENTINELLE_STATE: path.join(T, 'state-baseline') }
  fs.writeFileSync(ghLog, '')
  spawnSync(process.execPath, [CLI, 'run', '--baseline'], { env: fresh, encoding: 'utf8', timeout: 600_000 })
  check('baseline sends nothing', !/create|comment/.test(ghCalls()))
  spawnSync(process.execPath, [CLI, 'run'], { env: fresh, encoding: 'utf8', timeout: 600_000 })
  check('the next run is silent', !/create|comment/.test(ghCalls()))

  console.log(`\n${ok} checks passed`)
} finally {
  fs.rmSync(T, { recursive: true, force: true })
}
