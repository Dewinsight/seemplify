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
  authorization?: {
    roleKeys?: string[];
    permissionsByApp?: Record<string, string[]>;
    payrollByCountry?: { countries?: string[]; permissions?: string[] } | null;
  };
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

/** Payroll for some countries only: which, and the rights held there. Null when there is no such limit. */
export function payrollCountryGrant(organization: OrganizationClaim): { countries: string[]; permissions: string[] } | null {
  const grant = organization?.authorization?.payrollByCountry;
  if (!grant) return null;
  const countries = Array.isArray(grant.countries) ? grant.countries : [];
  return { countries, permissions: countries.length && Array.isArray(grant.permissions) ? grant.permissions : [] };
}

/** Prepares and runs payroll, for every country or for some. */
export function canRunPayroll(organization: OrganizationClaim): boolean {
  const grant = payrollCountryGrant(organization);
  if (grant) return grant.permissions.includes('compensation:manage:all') && grant.permissions.includes('payrollrun:manage');
  return canManagePayroll(organization);
}

/** Where a page for every country sends someone who cannot open it. */
export function withoutFullPayroll(organization: OrganizationClaim): string {
  return canRunPayroll(organization) ? '/admin/group' : '/dashboard';
}

/** Changes payroll settings, none of which shows anyone's pay. */
export function canConfigurePayroll(organization: OrganizationClaim): boolean {
  const permissions = payrollPermissions(organization);
  if (permissions) return permissions.includes('admin:settings');
  return ['owner', 'admin', 'hr_manager'].includes(organization?.role || '');
}

const SETTINGS_PAGES = ['/admin/settings/employer-entities', '/admin/settings/tax', '/admin/settings/payroll-workflow', '/admin/currencies'];

/** Pages that show one country at a time, so HR of some countries can use them. */
const COUNTRY_VIEW_PAGES = /^\/admin\/(group|payroll-approvals|reports|runs(\/[^/]+)?)$/;
const COUNTRY_WORK_PAGES = /^\/admin\/(run|staff-pay|employees\/pay-import|employees\/[^/]+\/pay-setup|settings\/companies|settings\/pay-templates(\/[^/]+)?)$/;

export function isCountryPayrollPage(pathname: string, runsPayroll: boolean): boolean {
  return COUNTRY_VIEW_PAGES.test(pathname) || (runsPayroll && COUNTRY_WORK_PAGES.test(pathname));
}

export function isPayrollSettingsPage(pathname: string): boolean {
  return SETTINGS_PAGES.some((page) => pathname === page || pathname.startsWith(`${page}/`));
}
