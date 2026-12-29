// Deep links from an IdP People profile into the HR apps that own the records.
// Identity never copies leave, attendance or payroll data; it only links.
// Every target app keys employees by the IdP subject (`sub`) and enforces its
// own authorization, so a link is navigation, not a grant.

function joinUrl(base, path) {
  const root = String(base || '').trim().replace(/\/+$/, '')
  return root ? `${root}${path}` : ''
}

// person.isSelf / scope describe the viewer relative to the profile being viewed.
// `permissionsByApp` is the viewer's own permission matrix. An HR scope in
// Identity does not include pay, so the payroll link follows payroll's rule.
export function buildPeopleRecordLinks({ person, scope, appUrl, permissionsByApp = null }) {
  const sub = encodeURIComponent(person.sub || '')
  const self = Boolean(person.isSelf)
  const payroll = permissionsByApp?.['payroll-management']
  const managesPayroll = permissionsByApp
    ? (payroll || []).includes('compensation:manage:all') && payroll.includes('payrollrun:manage')
    : scope === 'organization'
  const links = [
    {
      appId: 'leave-management',
      label: 'Leave balance',
      // Leave has no per-employee page yet: HR/managers land on the People
      // entitlements tab; employees on their own dashboard (shows balances).
      href: joinUrl(appUrl('leave-management'), self ? '/dashboard' : '/admin?tab=people'),
      precision: self ? 'employee' : 'closest'
    },
    {
      appId: 'time-attendance',
      label: 'Attendance',
      href: joinUrl(appUrl('time-attendance'), self ? '/timesheets' : `/team/${sub}`),
      precision: 'employee'
    },
    {
      appId: 'payroll-management',
      label: 'Payroll',
      // Per-employee payroll is for people who run payroll; others see their own payslips.
      href: managesPayroll && !self
        ? joinUrl(appUrl('payroll-management'), `/admin/employees/${sub}`)
        : self ? joinUrl(appUrl('payroll-management'), '/payslips') : '',
      precision: 'employee',
      unavailableReason: !managesPayroll && !self ? 'Payroll records are visible to people who run payroll' : ''
    },
    {
      appId: 'performance-management',
      label: 'Performance',
      href: joinUrl(appUrl('performance-management'), self ? '/dashboard' : `/team/${sub}`),
      precision: 'employee'
    }
  ]
  return links.map(link => ({ ...link, available: Boolean(link.href) }))
}
