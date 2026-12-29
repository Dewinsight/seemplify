import { getDerivedManagerAccountId } from './teamManager.js'
import { managedTeamIds, organizationTeams, toId } from './teamAuthority.js'

// People directory (SS-9, IMP-08). Pure functions so the visibility rules can
// be tested without a database. Identity remains the only authority: HR status
// comes from the caller's resolved `identity` permissions, manager scope from
// Team/department records owned by this IdP.
//
// Every active member finds every colleague. What they see differs:
//
//   basic -> name, photo, job title, department, team, line manager, work
//            email and work phone
//   full  -> also employee ID, mobile phone, start date, employment history
//            and links to the person's records
//
// Full detail is for the person themselves, for the managers of their teams
// (line manager, team lead, department head, and the teams below) and for HR.
//
//   organization scope  -> HR (identity `members.manage`): full for everyone
//   managed_teams scope -> a manager: full for managed people and themselves
//   self scope          -> everyone else: full for themselves only

export const PEOPLE_SEARCH_FIELDS = Object.freeze(['name', 'email', 'department', 'team', 'designation'])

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
  const managed = managedTeamIds({ organization, nodes, accountId: toId(actorId) })
  const managedPeople = new Set()
  for (const team of nodes) {
    if (!managed.has(toId(team))) continue
    for (const membership of team.members || []) {
      if (membership.status !== 'inactive') managedPeople.add(toId(membership.account))
    }
  }
  managedPeople.delete(toId(actorId))
  if (isHr) return { scope: 'organization', actor, members, nodes, managedPeople, canSeeFully: () => true }
  return {
    scope: managed.size ? 'managed_teams' : 'self',
    actor,
    members,
    nodes,
    managedPeople,
    canSeeFully: accountId => toId(accountId) === toId(actorId) || managedPeople.has(toId(accountId))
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
    joinedAt: member.joinedAt || null,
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

// Leaves restricted fields out, rather than blanking them in the page, so they
// never reach the browser.
function forViewer(person, canSeeFully) {
  const { employeeId, joinedAt, ...basic } = stripInternal(person)
  return canSeeFully(person.accountId)
    ? { ...basic, employeeId, joinedAt, access: 'full' }
    : { ...basic, access: 'basic' }
}

export function matchesPeopleQuery(person, query = '') {
  const tokens = String(query || '').toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true
  // `employeeId` is absent for people the viewer sees at the basic level, so a
  // search cannot confirm it.
  const haystack = [person.name, person.email, person.employeeId, person.jobTitle, person.departmentName, ...person.teamNames]
    .map(value => String(value || '').toLowerCase())
  return tokens.every(token => haystack.some(value => value.includes(token)))
}

const sameText = (left, right) => String(left || '').trim().toLowerCase() === String(right || '').trim().toLowerCase()
const pageNumber = (value) => Math.max(1, Math.floor(Number(value)) || 1)
export const PEOPLE_PAGE_SIZE = 50

export function buildPeopleDirectory({ organization, teams = [], actorId, isHr = false, q = '', department = '', designation = '', team = '', page = 1, pageSize = PEOPLE_PAGE_SIZE }) {
  const context = resolvePeopleScope({ organization, teams, actorId, isHr })
  const query = String(q || '').trim().slice(0, 200)
  const filters = { department: String(department || '').trim().slice(0, 120), designation: String(designation || '').trim().slice(0, 120) }
  const myTeam = team === 'mine'
  const visible = context.members
    .filter(member => !myTeam || context.managedPeople.has(toId(member.account)))
    .map(member => forViewer(describeMember({ organization, nodes: context.nodes, member, actorId }), context.canSeeFully))
  const matching = visible
    .filter(person => !filters.department || person.departmentId === filters.department || sameText(person.departmentName, filters.department))
    .filter(person => !filters.designation || sameText(person.jobTitle, filters.designation))
    .filter(person => matchesPeopleQuery(person, query))
    .sort((a, b) => a.name.localeCompare(b.name))
  const pages = Math.max(1, Math.ceil(matching.length / pageSize))
  const current = Math.min(pageNumber(page), pages)
  const people = matching.slice((current - 1) * pageSize, current * pageSize)
  const options = (values) => [...new Map(values.filter(Boolean).map(value => [value.toLowerCase(), value])).values()]
    .sort((a, b) => a.localeCompare(b))

  return {
    organizationId: toId(organization),
    organizationName: organization.name || '',
    scope: context.scope,
    query,
    searchFields: PEOPLE_SEARCH_FIELDS,
    filters,
    myTeam,
    managesPeople: context.managedPeople.size > 0,
    filterOptions: {
      departments: options(visible.map(person => person.departmentName)),
      designations: options(visible.map(person => person.jobTitle))
    },
    visibleCount: visible.length,
    total: matching.length,
    page: current,
    pages,
    pageSize,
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
  const full = context.canSeeFully(member.account)
  const person = describeMember({ organization, nodes: context.nodes, member, actorId })
  const phones = member.account.profile?.personalInfo?.phoneNumbers || {}
  const lineManagers = lineManagersFor({ organization, nodes: context.nodes, person, members: context.members })
    .map(manager => ({ ...manager, canViewProfile: true }))

  return {
    ...forViewer(person, context.canSeeFully),
    scope: context.scope,
    contact: {
      email: person.email,
      workPhone: String(phones.work || '').trim(),
      ...(full ? { mobilePhone: String(phones.mobile || '').trim() } : {})
    },
    lineManagers,
    emptyStates: EMPTY,
    records: full ? recordLinks(stripInternal(person), { scope: context.scope }) : []
  }
}

/**
 * Employee records for a trusted product service (People Transitions), with
 * the line manager resolved the same way the People pages resolve it.
 */
export function buildEmployeeRecords({ organization, teams = [], includeInactive = false }) {
  const nodes = organizationTeams(organization, teams)
  const everyone = (organization.members || []).filter(member => member.account && typeof member.account === 'object')
  const active = activeMembers(organization)
  return (includeInactive ? everyone : active).map(member => {
    const person = describeMember({ organization, nodes, member, actorId: '' })
    const [manager] = lineManagersFor({ organization, nodes, person, members: active })
    return {
      userId: person.accountId,
      idpSubject: person.sub,
      name: person.name,
      email: person.email,
      picture: person.picture,
      employeeId: person.employeeId,
      designation: person.jobTitle,
      role: member.role || 'staff',
      status: !member.status || member.status === 'active' ? 'active' : 'inactive',
      joinedAt: member.joinedAt || null,
      departmentId: person.departmentId,
      departmentName: person.departmentName,
      teams: person.teams,
      managerId: manager?.accountId || null,
      managerName: manager?.name || ''
    }
  }).sort((a, b) => a.name.localeCompare(b.name))
}
