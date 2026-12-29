/**
 * What a person may open in payroll. The API decides; this mirrors its rules
 * (backend middleware/rbac.js) so pages show only what will load.
 *
 * With the permissions Identity signs, managing payroll means reading and
 * changing everyone's pay. Without them (an older session) the organization
 * role decides, and an organization admin is not a payroll administrator.
 */
type OrganizationClaim = {
  id?: string;
  role?: string;
  authorization?: { roleKeys?: string[]; permissionsByApp?: Record<string, string[]> };
} | null | undefined;

const APP_ID = 'payroll-management';

export function payrollPermissions(organization: OrganizationClaim): string[] | null {
  const permissions = organization?.authorization?.permissionsByApp?.[APP_ID];
  return Array.isArray(permissions) ? permissions : null;
}

/** Runs payroll and sees everyone's pay. */
export function canManagePayroll(organization: OrganizationClaim): boolean {
  const permissions = payrollPermissions(organization);
  if (permissions) return permissions.includes('compensation:manage:all') && permissions.includes('payrollrun:manage');
  return ['owner', 'hr_manager'].includes(organization?.role || '');
}

/** Changes payroll settings, none of which shows anyone's pay. */
export function canConfigurePayroll(organization: OrganizationClaim): boolean {
  const permissions = payrollPermissions(organization);
  if (permissions) return permissions.includes('admin:settings');
  return ['owner', 'admin', 'hr_manager'].includes(organization?.role || '');
}

const SETTINGS_PAGES = ['/admin/settings/employer-entities', '/admin/settings/tax', '/admin/settings/payroll-workflow', '/admin/currencies'];

export function isPayrollSettingsPage(pathname: string): boolean {
  return SETTINGS_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`));
}
