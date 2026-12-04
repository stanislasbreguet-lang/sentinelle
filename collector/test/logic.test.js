import { test } from 'node:test'
import assert from 'node:assert/strict'
import { admission, LIMITS, alertText, withoutLinks, cleanReport, fingerprint, normalizeMessage, safeEqual, topFrame } from '../src/logic.js'

test('cleanReport keeps the path without query or fragment', () => {
  const e = cleanReport({ message: 'boom', stack: 'x', page: '/game/42?token=secret#a', release: 'abc123' })
  assert.ok(e)
  assert.equal(e.page, '/game/42')
  assert.equal(e.type, 'error')
})

test('cleanReport drops noise and empty reports', () => {
  assert.equal(cleanReport({ message: 'Script error.' }), null)
  assert.equal(cleanReport({ message: 'ResizeObserver loop limit exceeded' }), null)
  assert.equal(cleanReport({ message: 'x', stack: 'at f (chrome-extension://abc/x.js:1:1)' }), null)
  assert.equal(cleanReport({ message: '' }), null)
  assert.equal(cleanReport('not an object'), null)
})

test('cleanReport truncates, and refuses a page that is not a path', () => {
  const e = cleanReport({ message: 'a'.repeat(1000), page: 'https://elsewhere.com/x', release: '<script>' })
  assert.ok(e)
  assert.equal(e.message.length, 300)
  assert.equal(e.page, '')
  assert.equal(e.release, 'script')
})

test('cleanReport keeps known types only', () => {
  assert.equal(cleanReport({ message: 'x', type: 'server' })?.type, 'server')
  assert.equal(cleanReport({ message: 'x', type: 'rejection' })?.type, 'rejection')
  assert.equal(cleanReport({ message: 'x', type: 'other' })?.type, 'error')
})

test('normalizeMessage neutralises numbers and ids', () => {
  assert.equal(normalizeMessage('Game 123 not found (id deadbeef42)'), 'Game N not found (id H)')
})

test('topFrame drops line, column, host and build hash', () => {
  const stack = 'TypeError: x\n    at render (https://app.vercel.app/assets/index-B4dF9xQz.js:12:345)\n    at other (y.js:1:1)'
  assert.equal(topFrame(stack), 'at render (/assets/index-*.js)')
})

test('one bug in two builds = one fingerprint; another project = another', async () => {
  const a = cleanReport({ message: 'Game 1 not found', stack: 'at f (https://x.app/assets/index-AAAAAAAA.js:1:2)' })
  const b = cleanReport({ message: 'Game 2 not found', stack: 'at f (https://x.app/assets/index-BBBBBBBB.js:9:9)' })
  assert.ok(a && b)
  assert.equal(await fingerprint('p', a), await fingerprint('p', b))
  assert.notEqual(await fingerprint('p', a), await fingerprint('q', a))
})

test('safeEqual compares tokens', () => {
  assert.ok(safeEqual('abc', 'abc'))
  assert.ok(!safeEqual('abc', 'abd'))
  assert.ok(!safeEqual('abc', 'abcd'))
  assert.ok(!safeEqual('', 'a'))
})

test('alertText is plain, short text in the chosen language', () => {
  const e = cleanReport({ message: 'boom', type: 'server', page: '/api/x?t=1', release: 'abcdef123456', stack: 'at f (https://a.b/c-AAAAAAAA.js:1:2)' })
  assert.ok(e)
  assert.equal(alertText('shop', e), '🔴 shop · new error (server)\nboom\npage /api/x · version abcdef1\nat f (/c-*.js)')
  assert.match(alertText('shop', e, 'fr'), /nouvelle erreur \(serveur\)/)
})

test('alert text carries no link from the visitor', () => {
  assert.equal(withoutLinks('go to https://evil.example/x or www.evil.io now, or evil-site.com/login'), 'go to [link] or [link] now, or [link]')
  assert.equal(withoutLinks('Cannot read index.js line 3'), 'Cannot read index.js line 3')
  assert.equal(withoutLinks('see evil.fr, bit.ly/x, shady.anything/path or ask @scammer_bot'), 'see [link] [link] [link] or ask @[user]')
  assert.equal(withoutLinks("Cannot read properties of undefined (reading 'e.map')"), "Cannot read properties of undefined (reading 'e.map')")
  const e = cleanReport({ message: 'Visit http://phish.example now' })
  assert.ok(e)
  assert.match(alertText('shop', e), /Visit \[link\] now/)
})

test('alertText: no visitor link in the page or the stack line either', () => {
  const e = { type: 'error', message: 'x', page: '/ login at evil-site.com', stack: 'at f (https://evil.example/a.js:1:1)', release: '' }
  assert.doesNotMatch(alertText('shop', e), /evil/)
})

test('admission: a full share evicts an old browser error instead of refusing the new one', () => {
  const { perProject: max, browserShare: share } = LIMITS
  assert.equal(admission({ n: 0, browser: 0 }, 'error'), 'insert')
  assert.equal(admission({ n: share, browser: share }, 'error'), 'evict-browser')
  assert.equal(admission({ n: max, browser: share }, 'server'), 'evict-browser')
  assert.equal(admission({ n: max - 1, browser: share }, 'server'), 'insert')
  // Only server errors left: nothing a browser may evict, and a server error is not dropped for another.
  assert.equal(admission({ n: max, browser: 0 }, 'server'), 'refuse')
  assert.equal(admission({ n: max, browser: 0 }, 'error'), 'refuse')
})
