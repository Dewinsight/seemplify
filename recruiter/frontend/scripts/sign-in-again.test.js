const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')

const { outputText } = ts.transpileModule(readFileSync(path.join(__dirname, '..', 'utils/signInAgain.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } })

const newStore = (blocked) => {
  const items = new Map()
  const guard = (run) => (...args) => { if (blocked) throw new Error('blocked'); return run(...args) }
  return { getItem: guard((key) => items.get(key) ?? null), setItem: guard((key, value) => items.set(key, value)), removeItem: guard((key) => items.delete(key)) }
}
const openPage = (store, page = '/jobs?tab=open', now = 1000) => {
  const visits = []
  const [pathname, search = ''] = page.split('?')
  const window = { location: { pathname, search: search && `?${search}`, origin: 'https://recruiter.example.test', assign: (url) => visits.push(url) } }
  const api = {}
  new Function('exports', 'require', 'window', 'sessionStorage', 'Date', outputText)(
    api, () => ({ getApiBaseUrl: () => 'https://api.example.test' }), window, store, { now: () => now })
  return { ...api, visits }
}

test('signs in again once, then returns to the same page once', () => {
  const store = newStore()
  const before = openPage(store)
  assert.equal(before.signInAgainOnce(), true)
  assert.equal(before.signInAgainOnce(), true)
  assert.deepEqual(before.visits, ['https://api.example.test/api/auth/oidc/start?returnTo=https%3A%2F%2Frecruiter.example.test%2Flogin'])

  const after = openPage(store, '/oidc/callback', 5000)
  assert.equal(after.pageBeforeSignIn(), '/jobs?tab=open')
  assert.equal(after.pageBeforeSignIn(), '/jobs?tab=open')
  assert.equal(openPage(store, '/oidc/callback', 6000).pageBeforeSignIn(), '')
})

test('a sign-in that does not help cannot loop', () => {
  const store = newStore()
  openPage(store).signInAgainOnce()
  openPage(store, '/oidc/callback', 5000).pageBeforeSignIn()
  const again = openPage(store, '/jobs', 6000)
  assert.equal(again.signInAgainOnce(), false)
  assert.deepEqual(again.visits, [])
  assert.equal(openPage(store, '/jobs', 1000 + 121000).signInAgainOnce(), true)
})

test('blocked storage never starts an automatic sign-in', () => {
  const page = openPage(newStore(true))
  assert.equal(page.signInAgainOnce(), false)
  assert.deepEqual(page.visits, [])
})

test('only pages on this site are returned to', () => {
  for (const page of ['//example.test', '/\\example.test']) {
    const store = newStore()
    openPage(store, page).signInAgain()
    assert.equal(openPage(store, '/oidc/callback', 2000).pageBeforeSignIn(), '')
  }
})
