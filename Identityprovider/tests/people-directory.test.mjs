import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildPeopleDirectory,
  buildPersonProfile,
  PEOPLE_EMPTY_STATES
} from '../src/utils/peopleDirectory.js'
import { peopleFixture } from './fixtures/people-fixture.mjs'

const ids = result => result.people.map(person => person.accountId).sort()
const fullIds = result => result.people.filter(person => person.access === 'full').map(person => person.accountId).sort()
const EVERYONE = ['dhead', 'emp', 'hr', 'infra', 'lead', 'loner', 'owner', 'seller', 'smgr']

test('HR sees every active member (excluding inactive) across all teams', () => {
  const result = buildPeopleDirectory({ ...peopleFixture(), actorId: 'hr', isHr: true })
  assert.equal(result.scope, 'organization')
  assert.deepEqual(ids(result), ['dhead', 'emp', 'hr', 'infra', 'lead', 'loner', 'owner', 'seller', 'smgr'])
})

test('everyone finds every active colleague, and never someone inactive', () => {
  for (const actorId of ['emp', 'lead', 'dhead', 'loner']) {
    assert.deepEqual(ids(buildPeopleDirectory({ ...peopleFixture(), actorId })), EVERYONE)
  }
})

test('a line manager sees full detail for self, their team and descendant teams only', () => {
  const result = buildPeopleDirectory({ ...peopleFixture(), actorId: 'lead' })
  assert.equal(result.scope, 'managed_teams')
  assert.deepEqual(fullIds(result), ['emp', 'infra', 'lead'])
})

test('a team_lead team role carries the same manager scope', () => {
  const fixture = peopleFixture()
  fixture.teams[2].members[0].role = 'team_lead'
  assert.deepEqual(fullIds(buildPeopleDirectory({ ...fixture, actorId: 'smgr' })), ['seller', 'smgr'])
})

test('a department head sees full detail for every team in their department', () => {
  const result = buildPeopleDirectory({ ...peopleFixture(), actorId: 'dhead' })
  assert.equal(result.scope, 'managed_teams')
  assert.deepEqual(fullIds(result), ['dhead', 'emp', 'infra', 'lead'])
})

test('an employee sees full detail only for themselves, even when they lead a team in another organization', () => {
  const result = buildPeopleDirectory({ ...peopleFixture(), actorId: 'emp' })
  assert.equal(result.scope, 'self')
  assert.deepEqual(fullIds(result), ['emp'])
})

test('restricted fields are absent for a colleague, and cannot be confirmed by searching', () => {
  const find = q => buildPeopleDirectory({ ...peopleFixture(), actorId: 'seller', q }).people
  const [infra] = find('infra@example.test')
  assert.equal(infra.access, 'basic')
  for (const field of ['employeeId', 'joinedAt']) assert.ok(!(field in infra), `${field} must be left out`)
  assert.deepEqual(find('emp-077'), [])
  const profile = buildPersonProfile({ ...peopleFixture(), actorId: 'seller', memberId: 'emp', recordLinks: () => [{ appId: 'payroll-management' }] })
  assert.equal(profile.contact.workPhone, '+1 555 0100')
  assert.ok(!('mobilePhone' in profile.contact))
  assert.deepEqual(profile.records, [])
})

test('filters by department and job title, with the choices to offer', () => {
  const view = options => buildPeopleDirectory({ ...peopleFixture(), actorId: 'emp', ...options })
  assert.deepEqual(ids(view({ department: 'sales' })), ['seller', 'smgr'])
  assert.deepEqual(ids(view({ designation: 'Software Engineer' })), ['emp'])
  assert.deepEqual(ids(view({ department: 'Sales', designation: 'Software Engineer' })), [])
  assert.ok(view({}).filterOptions.departments.includes('Engineering'))
  assert.ok(view({}).filterOptions.designations.includes('Software Engineer'))
})

test('long lists come in pages, and a page past the end shows the last one', () => {
  const page = number => buildPeopleDirectory({ ...peopleFixture(), actorId: 'emp', page: number, pageSize: 4 })
  assert.deepEqual([page(1).people.length, page(2).people.length, page(3).people.length, page(1).pages], [4, 4, 1, 3])
  assert.equal(page(99).page, 3)
  assert.equal(page('nonsense').page, 1)
  assert.deepEqual([1, 2, 3].flatMap(number => ids(page(number))).sort(), EVERYONE)
})

test('non-members and inactive members cannot obtain a directory', () => {
  for (const actorId of ['stranger', 'gone']) {
    assert.throws(() => buildPeopleDirectory({ ...peopleFixture(), actorId, isHr: true }), error => error.status === 403)
  }
})

const search = q => ids(buildPeopleDirectory({ ...peopleFixture(), actorId: 'hr', isHr: true, q }))

test('search by name (case-insensitive, partial)', () => assert.deepEqual(search('lovelace'), ['emp']))
test('search by email', () => assert.deepEqual(search('seller@example.test'), ['seller']))
test('search by employee ID', () => assert.deepEqual(search('emp-077'), ['infra']))
test('search by department', () => assert.deepEqual(search('sales'), ['seller', 'smgr']))
test('search by team', () => assert.deepEqual(search('infrastructure'), ['infra']))
test('multi-word search requires every word to match some field', () => {
  assert.deepEqual(search('engineering ada'), ['emp'])
  assert.deepEqual(search('engineering sam'), [])
})

test('profile shows job title, department, team, line manager and contact details', () => {
  const profile = buildPersonProfile({ ...peopleFixture(), actorId: 'hr', isHr: true, memberId: 'emp' })
  assert.equal(profile.jobTitle, 'Software Engineer')
  assert.equal(profile.departmentName, 'Engineering')
  assert.deepEqual(profile.teamNames, ['Platform'])
  assert.deepEqual(profile.lineManagers.map(manager => [manager.accountId, manager.source]), [['lead', 'team']])
  assert.deepEqual(profile.contact, { email: 'emp@example.test', workPhone: '+1 555 0100', mobilePhone: '+1 555 0199' })
})

test('profile can be addressed by IdP subject as well as account id', () => {
  assert.equal(buildPersonProfile({ ...peopleFixture(), actorId: 'hr', isHr: true, memberId: 'sub-emp' }).accountId, 'emp')
})

test('a team manager reports to the parent team manager, falling back to the department head', () => {
  const lead = buildPersonProfile({ ...peopleFixture(), actorId: 'hr', isHr: true, memberId: 'lead' })
  assert.deepEqual(lead.lineManagers.map(manager => [manager.accountId, manager.source]), [['dhead', 'department']])
  const infra = buildPersonProfile({ ...peopleFixture(), actorId: 'hr', isHr: true, memberId: 'infra' })
  assert.deepEqual(infra.lineManagers.map(manager => manager.accountId), ['lead'])
})

test('missing fields produce empty values the view replaces with clear empty states', () => {
  const profile = buildPersonProfile({ ...peopleFixture(), actorId: 'hr', isHr: true, memberId: 'loner' })
  assert.equal(profile.jobTitle, '')
  assert.equal(profile.departmentName, '')
  assert.deepEqual(profile.teamNames, [])
  assert.deepEqual(profile.lineManagers, [])
  assert.equal(profile.contact.workPhone, '')
  assert.equal(profile.emptyStates.lineManager, PEOPLE_EMPTY_STATES.lineManager)
  assert.ok(!JSON.stringify(profile).includes('undefined'))
})

test('profile detail matrix: HR all, manager own team, employee self only', () => {
  const view = (actorId, memberId, isHr = false) => {
    try {
      return buildPersonProfile({ ...peopleFixture(), actorId, isHr, memberId }).access
    } catch (error) {
      return error.status
    }
  }
  assert.equal(view('hr', 'seller', true), 'full')
  assert.equal(view('lead', 'emp'), 'full')
  assert.equal(view('lead', 'infra'), 'full')
  assert.equal(view('lead', 'seller'), 'basic')
  assert.equal(view('emp', 'emp'), 'full')
  assert.equal(view('emp', 'lead'), 'basic')
  assert.equal(view('emp', 'seller'), 'basic')
  assert.equal(view('seller', 'emp'), 'basic')
  assert.equal(view('stranger', 'emp'), 403)
  assert.equal(view('hr', 'gone', true), 404)
  assert.equal(view('hr', 'nobody', true), 404)
})

test('record links are produced for the viewed person', () => {
  const profile = buildPersonProfile({
    ...peopleFixture(), actorId: 'emp', memberId: 'emp',
    recordLinks: person => [{ appId: 'leave-management', href: `https://leave.example/${person.sub}` }]
  })
  assert.deepEqual(profile.records, [{ appId: 'leave-management', href: 'https://leave.example/sub-emp' }])
})
