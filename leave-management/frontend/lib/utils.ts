import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { format, parseISO } from 'date-fns';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(date: string | Date, formatStr: string = 'MMM dd, yyyy') {
  const d = typeof date === 'string' ? parseISO(date) : date;
  return format(d, formatStr);
}

export function formatDateRange(startDate: string | Date, endDate: string | Date) {
  const start = formatDate(startDate);
  const end = formatDate(endDate);

  if (start === end) {
    return start;
  }

  return `${start} - ${end}`;
}

export function getLeaveTypeLabel(type: string, configuredName?: string): string {
  if (configuredName) return configuredName;
  const labels: Record<string, string> = {
    annual: 'Annual Leave',
    sick: 'Sick Leave',
    personal: 'Personal Leave',
    maternity: 'Maternity Leave',
    paternity: 'Paternity Leave',
    unpaid: 'Unpaid Leave',
  };
  return labels[type] || type
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function getLeaveTypeColor(type: string): string {
  const colors: Record<string, string> = {
    annual: 'bg-blue-100 text-blue-800',
    sick: 'bg-red-100 text-red-800',
    personal: 'bg-purple-100 text-purple-800',
    maternity: 'bg-pink-100 text-pink-800',
    paternity: 'bg-cyan-100 text-cyan-800',
    unpaid: 'bg-gray-100 text-gray-800',
  };
  return colors[type] || 'bg-gray-100 text-gray-800';
}

export function getStatusColor(status: string): string {
  const colors: Record<string, string> = {
    pending: 'bg-yellow-100 text-yellow-800',
    approved: 'bg-green-100 text-green-800',
    rejected: 'bg-red-100 text-red-800',
    cancelled: 'bg-gray-100 text-gray-800',
  };
  return colors[status] || 'bg-gray-100 text-gray-800';
}

export function getStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    pending: 'Pending',
    approved: 'Approved',
    rejected: 'Rejected',
    cancelled: 'Cancelled',
  };
  return labels[status] || status;
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return count === 1 ? singular : plural || `${singular}s`;
}

export function getEntitlementAdjustmentLabel(adjustment: {
  operation?: 'add' | 'deduct' | 'set' | 'reset';
  delta: number;
}) {
  const operation = adjustment.operation || (adjustment.delta > 0 ? 'add' : adjustment.delta < 0 ? 'deduct' : 'set');
  if (operation === 'add') return `Added ${Math.abs(adjustment.delta)} days`;
  if (operation === 'deduct') return `Deducted ${Math.abs(adjustment.delta)} days`;
  if (operation === 'reset') return 'Reset to organization default';
  return 'Set exact total';
}

/** SS-6: plain-language description of how a leave request was routed. */
export function describeApprovalRoute(route?: {
  rule: string;
  approverName?: string | null;
  teamName?: string | null;
  departmentName?: string | null;
  label?: string | null;
  noLineManagerReason?: string | null;
} | null, perspective: 'self' | 'other' = 'self'): { approver: string; how: string } | null {
  if (!route) return null;
  const approver = route.rule === 'hr' ? 'HR' : (route.label || route.approverName || 'your manager');
  // Why the request skipped a line manager, worded for the person it describes.
  const self = perspective === 'self';
  const skipped = route.noLineManagerReason === 'manages_own_team'
    ? (self ? 'You are the line manager of your team' : 'They are the line manager of their team')
    : route.noLineManagerReason === 'no_team'
      ? (self ? 'You are not in a team' : 'They are not in a team')
      : (self ? 'Your team has no line manager' : 'Their team has no line manager');
  if (route.rule === 'line_manager') {
    return { approver, how: route.teamName ? `Line manager of ${route.teamName}` : 'Line manager' };
  }
  if (route.rule === 'parent_team_manager') {
    return {
      approver,
      how: route.teamName
        ? `${skipped}, so it goes to the manager of ${route.teamName}`
        : `${skipped}, so it goes to the manager of the team above`,
    };
  }
  if (route.rule === 'department_head') {
    return {
      approver,
      how: route.departmentName
        ? `${skipped} and no manager above it, so it goes to the head of ${route.departmentName}`
        : `${skipped} and no manager above it, so it goes to the department head`,
    };
  }
  return { approver: 'HR', how: 'No manager or department head was found in the reporting line, so HR will approve' };
}

/**
 * SS-6: may this person open Leave's HR views (e.g. the no-line-manager list)?
 * Mirrors the backend's isOrganizationHr: Seemplify Identity members.manage in
 * the active organization (legacy tokens: owner/admin/hr_manager). The API
 * remains the authority and refuses everyone else.
 */
export function hasLeaveHrAccess(organization?: {
  role?: string;
  permissions?: string[];
  authorization?: { permissionsByApp?: Record<string, string[]> };
} | null): boolean {
  if (!organization) return false;
  const byApp = organization.authorization?.permissionsByApp;
  // A matrix without a Leave key: Identity excluded Leave for this member.
  if (byApp && !Object.prototype.hasOwnProperty.call(byApp, 'leave-management')) return false;
  if ((organization.permissions || []).includes('members.manage')) return true;
  if (byApp) return false;
  return ['owner', 'admin', 'hr_manager'].includes(organization.role || '');
}

type LeaveApproverOrganization = {
  role?: string;
  appPermissions?: Record<string, string[]>;
  authorization?: { permissionsByApp?: Record<string, string[]> };
  teamPermissions?: unknown;
  departmentHeadPermissions?: unknown;
} | null | undefined;

/**
 * May this person approve or reject leave at all (Approvals nav, page and
 * buttons)? Mirrors the backend gate requireLeavePermission('approve_leaves'):
 * once Seemplify Identity issues the central permission matrix, only Leave
 * `approve_leaves` or `approve_all_leaves` count (a matrix without a Leave
 * key counts as none). Tokens with no matrix at all: owner, admin,
 * hr_manager, an explicit grant, a line-manager team grant or a department
 * head. This only hides controls; the API decides every request.
 */
export function canApproveLeave(organization: LeaveApproverOrganization): boolean {
  if (!organization) return false;
  const byApp = organization.authorization?.permissionsByApp;
  if (byApp) {
    // The matrix is authoritative; no Leave key means Leave was excluded.
    const central = byApp['leave-management'] || [];
    return central.includes('approve_leaves') || central.includes('approve_all_leaves');
  }
  if (['owner', 'admin', 'hr_manager'].includes(organization.role || '')) return true;
  const explicit = organization.appPermissions?.['leave-management'] || [];
  if (explicit.includes('*') || explicit.includes('approve_leaves')) return true;
  const teamRows = Array.isArray(organization.teamPermissions) ? organization.teamPermissions : [];
  if (teamRows.some((row) => Array.isArray((row as { permissions?: unknown })?.permissions)
    && ((row as { permissions: string[] }).permissions).includes('approve_leaves'))) return true;
  return Array.isArray(organization.departmentHeadPermissions) && organization.departmentHeadPermissions.length > 0;
}
