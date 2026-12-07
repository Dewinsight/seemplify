import { getDerivedManagerAccountId } from './teamManager.js'
import { managedTeamIds, organizationTeams, toId } from './teamAuthority.js'

// People directory (SS-9). Pure functions so the visibility rules can be
// tested without a database. Identity remains the only authority: HR status
// comes from the caller's resolved `identity` permissions, manager scope from
// Team/department records owned by this IdP.
//
//   organization scope  -> HR (identity `members.manage`): every active member
//   managed_teams scope -> line_manager / team_lead / department head: self +
//                          members of managed teams and their descendant teams
//   self scope          -> everyone else: only their own profile

export const PEOPLE_SEARCH_FIELDS = Object.freeze(['name', 'email', 'employeeId', 'department', 'team'])

const EMPTY = Object.freeze({
  jobTitle: 'No job title recorded',
  department: 'No department assigned',
  team: 'Not on a team',
  lineManager: 'No line manager assigned',
  phone: 'No phone number on file'
})
export const PEOPLE_EMPTY_STATES = EMPTY

function peopleError(status, message, code) {
  return Object.assign(new Error(message), { status, code })
}

function activeMembers(organization) {
  return (organization.members || []).filter(member =>
    (!member.status || member.status === 'active') && member.account && typeof member.account === 'object')
}

function findDepartment(organization, departmentId) {
  const target = toId(departmentId)
  if (!target) return null
  return (organization.departments || []).find(department => toId(department) === target) || null
}

function displayName(account) {
  return String(account?.profile?.name || '').trim() ||
    String(account?.email || '').split('@')[0] ||
    'Unnamed member'
}

export function resolvePeopleScope({ organization, teams, actorId, isHr = false }) {
  const members = activeMembers(organization)
  const actor = members.find(member => toId(member.account) === toId(actorId))
  if (!actor) throw peopleError(403, 'Active organization membership required', 'ORGANIZATION_MEMBERSHIP_REQUIRED')

  const nodes = organizationTeams(organization, teams)
  if (isHr) return { scope: 'organization', actor, members, nodes, canSee: () => true }

  const managed = managedTeamIds({ organization, nodes, accountId: toId(actorId) })
  const visible = new Set([toId(actorId)])
  for (const team of nodes) {
    if (!managed.has(toId(team))) continue
    for (const membership of team.members || []) {
      if (membership.status !== 'inactive') visible.add(toId(membership.account))
    }
  }
  return {
    scope: managed.size ? 'managed_teams' : 'self',
    actor,
    members,
    nodes,
    canSee: accountId => visible.has(toId(accountId))
  }
}

function describeMember({ organization, nodes, member, actorId }) {
  const account = member.account
  const accountId = toId(account)
  const memberTeams = nodes.filter(team => (team.members || [])
    .some(entry => toId(entry.account) === accountId && entry.status !== 'inactive'))
  const department = findDepartment(organization, member.department) ||
    memberTeams.map(team => findDepartment(organization, team.department)).find(Boolean) || null

  return {
    accountId,
    sub: account.sub || '',
    name: displayName(account),
    email: account.email || '',
    picture: account.profile?.picture || null,
    employeeId: String(member.employeeId || '').trim(),
    jobTitle: String(member.designation || '').trim(),
    departmentId: department ? toId(department) : null,
    departmentName: department?.name || '',
    teams: memberTeams.map(team => ({ id: toId(team), name: team.name })),
    teamNames: memberTeams.map(team => team.name).filter(Boolean),
    isSelf: accountId === toId(actorId),
    _teams: memberTeams,
    _department: department
  }
}

function stripInternal(person) {
  const { _teams, _department, ...rest } = person
  return rest
}

export function matchesPeopleQuery(person, query = '') {
  const tokens = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  const haystack = [person.name, person.email, person.employeeId, person.departmentName, ...person.teamNames]
    .map(value => String(value || '').toLowerCase())
  return tokens.every(token => haystack.some(value => value.includes(token)))
}

export function buildPeopleDirectory({ organization, teams = [], actorId, isHr = false, q = '' }) {
  const context = resolvePeopleScope({ organization, teams, actorId, isHr })
  const query = String(q || '').trim().slice(0, 200)
  const visible = context.members
    .filter(member => context.canSee(member.account))
    .map(member => describeMember({ organization, nodes: context.nodes, member, actorId }))
  const people = visible
    .filter(person => matchesPeopleQuery(person, query))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(stripInternal)

  return {
    organizationId: toId(organization),
    organizationName: organization.name || '',
    scope: context.scope,
    query,
    searchFields: PEOPLE_SEARCH_FIELDS,
    visibleCount: visible.length,
    total: people.length,
    people
  }
}

function lineManagersFor({ organization, nodes, person, members }) {
  const accountById = new Map(members.map(member => [toId(member.account), member.account]))
  const results = []
  const seen = new Set()
  const push = (accountId, source, teamName = '') => {
    const id = toId(accountId)
    if (!id || id === person.accountId || seen.has(id) || !accountById.has(id)) return false
    seen.add(id)
    const account = accountById.get(id)
    results.push({ accountId: id, name: displayName(account), email: account.email || '', source, teamName })
    return true
  }

  for (const team of person._teams) {
    // Walk up the team tree until a line manager who is not the person is found,
    // so a team's own manager reports to the parent team's manager.
    let current = team
    const visited = new Set()
    while (current && !visited.has(toId(current))) {
      visited.add(toId(current))
      if (push(getDerivedManagerAccountId(current), 'team', current.name)) break
      current = nodes.find(node => toId(node) === toId(current.parentTeam))
    }
  }

  if (results.length === 0 && person._department) {
    push(person._department.headAccount, 'department', person._department.name)
  }
  return results
}

export function buildPersonProfile({ organization, teams = [], actorId, isHr = false, memberId, recordLinks = () => [] }) {
  const context = resolvePeopleScope({ organization, teams, actorId, isHr })
  const requested = String(memberId || '').trim()
  const member = context.members.find(entry =>
    toId(entry.account) === requested || (entry.account.sub && entry.account.sub === requested))
  if (!member) throw peopleError(404, 'Person not found in this organization', 'PERSON_NOT_FOUND')
  if (!context.canSee(member.account)) {
    throw peopleError(403, 'You can only view your own profile or people in teams you manage', 'PEOPLE_PROFILE_OUT_OF_SCOPE')
  }

  const person = describeMember({ organization, nodes: context.nodes, member, actorId })
  const phones = member.account.profile?.personalInfo?.phoneNumbers || {}
  const lineManagers = lineManagersFor({ organization, nodes: context.nodes, person, members: context.members })
    .map(manager => ({ ...manager, canViewProfile: context.canSee(manager.accountId) }))

  return {
    ...stripInternal(person),
    scope: context.scope,
    contact: {
      email: person.email,
      workPhone: String(phones.work || '').trim(),
      mobilePhone: String(phones.mobile || '').trim()
    },
    lineManagers,
    emptyStates: EMPTY,
    records: recordLinks(stripInternal(person), { scope: context.scope })
  }
}
