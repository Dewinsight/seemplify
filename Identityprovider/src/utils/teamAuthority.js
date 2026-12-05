// Shared line-manager authority used by every IdP surface that scopes people
// to "my team" (Performance directory, People directory). One definition keeps
// those surfaces from disagreeing about who a manager may see.
//
// A person manages a team when they are an active `line_manager` or
// `team_lead` member of it, or when they head the team's department.
// Authority extends to every descendant team (parentTeam chain).

export const ORGANIZATION_WIDE_ROLES = new Set(['owner', 'admin', 'hr_manager'])
export const TEAM_LEAD_ROLES = new Set(['line_manager', 'team_lead'])

export const toId = value => String(value?._id || value || '')

export function organizationTeams(organization, teams = []) {
  const organizationId = toId(organization)
  return (teams || []).filter(team => toId(team.organization) === organizationId)
}

export function expandDescendantTeams(nodes, roots) {
  const result = new Set(roots)
  let changed = true
  while (changed) {
    changed = false
    for (const team of nodes) {
      if (result.has(toId(team.parentTeam)) && !result.has(toId(team))) {
        result.add(toId(team))
        changed = true
      }
    }
  }
  return result
}

export function managedTeamIds({ organization, nodes, accountId }) {
  const target = toId(accountId)
  const headedDepartments = new Set((organization.departments || [])
    .filter(department => toId(department.headAccount) === target)
    .map(toId))
  return expandDescendantTeams(nodes, nodes
    .filter(team => headedDepartments.has(toId(team.department)) ||
      (team.members || []).some(member => toId(member.account) === target &&
        member.status !== 'inactive' && TEAM_LEAD_ROLES.has(member.role)))
    .map(toId))
}
