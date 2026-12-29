import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { buildQuickAccess, isQuickPage } from '../src/utils/quickAccess.js'
import { buildPeopleDirectory } from '../src/utils/peopleDirectory.js'
import { DEFAULT_ACCESS_ROLES } from '../src/config/accessControlCatalog.js'

const APPS = ['smarthr', 'people-transitions', 'leave-management', 'payroll-management', 'time-attendance', 'performance-management']

// The real role defaults, so a change to them that breaks a shortcut shows here.
function authorizationFor(...roleKeys) {
  const permissionsByApp = {}
  for (const role of DEFAULT_ACCESS_ROLES.filter(item => roleKeys.includes(item.key))) {
    for (const { appId, permissions } of role.grants) {
      permissionsByApp[appId] = [...new Set([...(permissionsByApp[appId] || []), ...permissions])]
    }
  }
  return { roleKeys, permissionsByApp }
}
const keys = (authorization, appIds = APPS) => Object.fromEntries(
  buildQuickAccess({ authorization, appIds, organizationId: 'org1' }).map(group => [group.key, group.items.map(item => item.key)]))

const PERSONAL = ['request-leave', 'payslips', 'people', 'attendance', 'performance']

test('an employee sees only their own shortcuts', () => {
  assert.deepEqual(keys(authorizationFor('employee')), { you: PERSONAL })
})

test('a line manager also gets their team, and nothing from HR', () => {
  assert.deepEqual(keys(authorizationFor('employee', 'line_manager')), {
    you: PERSONAL,
    team: ['request-hire', 'approve-leave', 'my-team', 'review-performance', 'team-attendance']
  })
})

test('HR gets the HR shortcuts, and team ones only when they lead a team', () => {
  const hr = ['create-employee', 'start-onboarding', 'hiring-requests', 'recruitment', 'run-payroll']
  assert.deepEqual(keys(authorizationFor('hr_manager')), { you: PERSONAL, hr: ['request-hire', ...hr] })
  assert.deepEqual(keys(authorizationFor('hr_manager', 'line_manager')).hr, hr)
})

test('an organization admin is not offered payroll', () => {
  assert.equal(keys(authorizationFor('organization_admin')).hr.includes('run-payroll'), false)
})

test('a recruiter manages recruitment but does not review requests', () => {
  assert.deepEqual(keys(authorizationFor('recruiter')).hr, ['recruitment'])
})

test('an app the person cannot open takes its shortcuts with it', () => {
  const groups = keys(authorizationFor('hr_manager'), ['leave-management'])
  assert.deepEqual(groups, { you: ['request-leave', 'people'], hr: ['create-employee'] })
})

test('nobody gets shortcuts without an organization or a membership', () => {
  assert.deepEqual(buildQuickAccess({ authorization: null, appIds: APPS, organizationId: 'org1' }), [])
  assert.deepEqual(buildQuickAccess({ authorization: authorizationFor('hr_manager'), appIds: APPS }), [])
})

test('launch only accepts pages on the list, for the app they belong to', () => {
  assert.equal(isQuickPage('smarthr', 'request-hire'), true)
  assert.equal(isQuickPage('payroll-management', 'request-hire'), false)
  for (const page of ['//evil.example', '../admin', '', undefined, ['request-hire']]) assert.equal(isQuickPage('smarthr', page), false)
})

test('every shortcut has a page waiting for it in the product', async () => {
  const folders = { smarthr: 'recruiter', 'leave-management': 'leave-management', 'payroll-management': 'payroll', 'time-attendance': 'time-attendance', 'performance-management': 'performance' }
  const items = buildQuickAccess({ authorization: authorizationFor('hr_manager', 'line_manager'), appIds: APPS, organizationId: 'org1' }).flatMap(group => group.items)
  for (const item of items) {
    const [, app, page] = /^\/launch\/([a-z-]+)\?page=([a-z-]+)$/.exec(item.href) || []
    if (!app) continue
    const source = await readFile(new URL(`../../${folders[app]}/frontend/components/OpenPage.tsx`, import.meta.url), 'utf8')
    assert.match(source, new RegExp(`'${page}'`), `${app} does not know ${page}`)
  }
})

test('"My team" lists the people someone manages, for HR as well as managers', () => {
  const person = id => ({ account: { _id: id, email: `${id}@example.test`, profile: { name: id } }, status: 'active' })
  const organization = { _id: 'org1', name: 'Org', departments: [], members: ['boss', 'worker', 'other'].map(person) }
  const teams = [{ _id: 't1', organization: 'org1', name: 'Ops', members: [{ account: 'boss', role: 'line_manager' }, { account: 'worker', role: 'member' }] }]
  const team = (actorId, isHr) => buildPeopleDirectory({ organization, teams, actorId, isHr, team: 'mine' }).people.map(item => item.accountId)
  assert.deepEqual(team('boss', false), ['worker'])
  assert.deepEqual(team('boss', true), ['worker'])
  assert.deepEqual(team('other', true), [])
  assert.deepEqual(team('worker', false), [])
})
