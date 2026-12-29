// Quick Access on the home page (IMP-11): the few actions a person's role calls
// for, each one a way into a page that already exists.
//
// These are entry points only. An item appears when the person's resolved
// permissions include it, and the page it opens checks the same permission
// again, so hiding or showing an item here never grants anything.

const MANAGER_ROLE_KEYS = new Set(['line_manager', 'team_lead', 'department_head'])

// `page` is the key the product itself knows; it maps the key to an address in
// its own code (see design-system/react/QuickLink.tsx). `path` is a page here.
const ITEMS = Object.freeze([
  { group: 'you', key: 'request-leave', label: 'Request leave', detail: 'Choose dates and send', app: 'leave-management', page: 'request-leave', needs: ['request_leaves'] },
  { group: 'you', key: 'payslips', label: 'View payslip', detail: 'Your pay, month by month', app: 'payroll-management', page: 'payslips', needs: ['payslip:view:own'] },
  { group: 'you', key: 'people', label: 'View people', detail: 'Find a colleague', path: () => '/people' },
  { group: 'you', key: 'attendance', label: 'View attendance', detail: 'Your recorded hours', app: 'time-attendance', page: 'my-attendance', needs: ['employee.view'] },
  { group: 'you', key: 'performance', label: 'View performance', detail: 'Your goals and reviews', app: 'performance-management', page: 'my-performance', needs: ['review:view:own'] },

  { group: 'team', key: 'request-hire', label: 'Request for hire', detail: 'Ask to fill a role', app: 'smarthr', page: 'request-hire', needs: ['request_hire'], groupWithoutTeam: 'hr' },
  { group: 'team', key: 'approve-leave', label: 'Approve leave', detail: 'Requests from your team', app: 'leave-management', page: 'approve-leave', needs: ['approve_leaves'] },
  { group: 'team', key: 'my-team', label: 'View my team', detail: 'The people you manage', path: () => '/people?team=mine' },
  { group: 'team', key: 'review-performance', label: 'Review performance', detail: 'Appraisals for your team', app: 'performance-management', page: 'review-performance', needs: ['review:view:direct_reports'] },
  { group: 'team', key: 'team-attendance', label: 'View team attendance', detail: 'Hours across your team', app: 'time-attendance', page: 'team-attendance', needs: ['team.view'] },

  { group: 'hr', key: 'create-employee', label: 'Create employee', detail: 'Invite someone to join', needs: ['members.invite'], path: organizationId => `/organizations/${encodeURIComponent(organizationId)}/invitations` },
  { group: 'hr', key: 'start-onboarding', label: 'Initiate onboarding', detail: 'For someone who accepted an offer', app: 'smarthr', mark: 'people-transitions', page: 'start-onboarding', needs: ['manage_people_transitions'] },
  { group: 'hr', key: 'hiring-requests', label: 'Review hiring requests', detail: 'Requests from managers', app: 'smarthr', page: 'hiring-requests', needs: ['review_hiring_requests'] },
  // Every member can work on jobs by default, so the ability to read hiring
  // requests is what marks someone out as recruiting for the organization.
  { group: 'hr', key: 'recruitment', label: 'Manage recruitment', detail: 'Jobs and candidates', app: 'smarthr', page: 'recruitment', needs: ['manage_jobs', 'view_hiring_requests'] },
  { group: 'hr', key: 'run-payroll', label: 'Initiate payroll', detail: 'Start a pay run', app: 'payroll-management', page: 'run-payroll', needs: ['payrollrun:manage'] }
])

const GROUPS = Object.freeze([
  { key: 'you', title: 'For you' },
  { key: 'team', title: 'Your team' },
  { key: 'hr', title: 'HR and administration' }
])

/** The pages of one product that the home page may open directly. */
export function isQuickPage(appId, page) {
  return typeof page === 'string' && ITEMS.some(item => item.app === appId && item.page === page)
}

/**
 * @param authorization result of resolveOrganizationAuthorization
 * @param appIds ids of the apps shown on this person's home page
 */
export function buildQuickAccess({ authorization, appIds = [], organizationId = '' }) {
  if (!authorization || !organizationId) return []
  const visibleApps = new Set(appIds)
  const managesPeople = (authorization.roleKeys || []).some(key => MANAGER_ROLE_KEYS.has(key))

  const groups = new Map(GROUPS.map(group => [group.key, { ...group, items: [] }]))
  for (const item of ITEMS) {
    if (item.app && !visibleApps.has(item.app)) continue
    if (item.mark && !visibleApps.has(item.mark)) continue
    const held = authorization.permissionsByApp?.[item.app || 'identity'] || []
    if (!(item.needs || []).every(permission => held.includes(permission))) continue
    const group = item.group === 'team' && !managesPeople ? item.groupWithoutTeam : item.group
    if (!group) continue
    groups.get(group).items.push({
      key: item.key,
      label: item.label,
      detail: item.detail,
      markAppId: item.mark || item.app || null,
      href: item.path ? item.path(organizationId) : `/launch/${item.app}?page=${item.page}`
    })
  }
  return [...groups.values()].filter(group => group.items.length > 0)
}
