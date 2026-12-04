// Contract: POST /api/internal/v1/memberships/reconcile `departments` (SS-6).
// The route module imports the whole server, so, like the other
// internal-membership tests, this reads the route source. The serializer is
// run for real in a sandbox; the rest of the handler is pinned by hash.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

const routeSource = fs.readFileSync(new URL('../src/routes/internalMemberships.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function loadSerializer() {
  const match = routeSource.match(/\/\/ <reconcile-departments>\n([\s\S]*?)\/\/ <\/reconcile-departments>/)
  assert.ok(match, 'serializer block is present')
  const context = {}
  vm.runInNewContext(`${match[1]}\nthis.serialize = serializeReconciliationDepartments`, context)
  return context.serialize
}

const id = (value) => ({ toString: () => value, valueOf: () => value })

test('departments: head, no head, deactivated head and nested department', () => {
  const serialize = loadSerializer()
  const organization = {
    members: [
      { account: { _id: id('acc-ceo'), sub: 'sub-ceo' }, status: 'active' },
      { account: { _id: id('acc-dee'), sub: 'sub-dee' }, status: 'active' },
      { account: { _id: id('acc-gone'), sub: 'sub-gone' }, status: 'inactive' },
    ],
    departments: [
      { _id: id('dept-root'), name: 'Company', parentDepartment: null, headAccount: id('acc-ceo'), description: 'x', isSystem: true },
      { _id: id('dept-ops'), name: 'Operations', parentDepartment: id('dept-root'), headAccount: id('acc-dee') },
      { _id: id('dept-empty'), name: 'Facilities', parentDepartment: id('dept-root'), headAccount: null },
      { _id: id('dept-left'), name: 'Logistics', parentDepartment: id('dept-ops'), headAccount: id('acc-gone') },
      { _id: id('dept-stranger'), name: 'Legal', parentDepartment: null, headAccount: id('acc-not-a-member') },
    ],
  }
  assert.deepEqual(JSON.parse(JSON.stringify(serialize(organization))), [
    { id: 'dept-root', name: 'Company', parentDepartmentId: null, headAccountId: 'acc-ceo' },
    { id: 'dept-ops', name: 'Operations', parentDepartmentId: 'dept-root', headAccountId: 'acc-dee' },
    { id: 'dept-empty', name: 'Facilities', parentDepartmentId: 'dept-root', headAccountId: null },
    { id: 'dept-left', name: 'Logistics', parentDepartmentId: 'dept-ops', headAccountId: null },
    { id: 'dept-stranger', name: 'Legal', parentDepartmentId: null, headAccountId: null },
  ])
})

test('departments: an organization without departments serializes to an empty list', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(loadSerializer()({ members: [] }))), [])
})

test('reconcile response is additive: every existing field is unchanged', () => {
  const start = routeSource.indexOf("router.post('/reconcile'")
  const end = routeSource.indexOf('\n})\n', start) + 4
  const handler = routeSource.slice(start, end)
  assert.match(handler, /teams: serializeReconciliationTeams\(teams, organization\),\n {4}departments: serializeReconciliationDepartments\(organization\)\n {2}\}\)/)
  const withoutDepartments = handler.replace(',\n    departments: serializeReconciliationDepartments(organization)', '')
  // sha256 of the handler before SS-6 (main at e5f37c63).
  assert.equal(
    crypto.createHash('sha256').update(withoutDepartments).digest('hex'),
    'b8ff4f5443bc484fbefa356f217b0db070d484916206b97d4b7a7e647b05eba0'
  )
})
