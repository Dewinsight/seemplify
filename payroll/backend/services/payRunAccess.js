'use strict';

/**
 * Who is acting on a pay template run (SS-16 phase 4, build spec section 8).
 *
 * Identity is the authority (AGENTS.md): the organization role and, when the
 * IdP sends them, the payroll permissions and role keys of the current
 * organization's claims. This module only reads them; it never grants.
 *
 * Approval-level roles a run's policy can name:
 * - `hr_manager`: an HR administrator of payroll (org role hr_manager, or any
 *   actor the HR guard admits: central payroll management permissions).
 * - `admin`, `owner`: the organization role.
 * - `payroll_finance`: the Identity role preset "Payroll finance approver"
 *   (`authorization.roleKeys` contains `payroll_finance`).
 * Every approver must also hold `payrollrun:approve`.
 */

const { getUserRole, canManagePayroll, canConfigurePayroll, hasPermission, getCurrentOrganization } = require('../middleware/rbac');

const FINANCE_ROLE_KEY = 'payroll_finance';
const LEVEL_ROLES = Object.freeze(['hr_manager', 'payroll_finance', 'admin', 'owner']);
const ADMIN_ROLES = new Set(['owner', 'admin']);

function currentOrganizationClaim(user) {
  const current = getCurrentOrganization(user) || {};
  const currentId = current.id || current._id?.toString?.();
  const listed = (user?.organizations || user?.userinfo?.organizations || [])
    .find((item) => currentId && String(item.id || item._id) === String(currentId));
  return { ...(listed || {}), ...current, authorization: current.authorization || listed?.authorization || null };
}

function organizationRole(user) {
  const claim = currentOrganizationClaim(user);
  return String(claim.role || user?.organizationRole || '');
}

function roleKeys(user) {
  const claim = currentOrganizationClaim(user);
  let keys = claim.authorization?.roleKeys;
  // The top-level `roles` claim is the IdP's current organization's role
  // keys: use it only when that is the organization payroll is acting in.
  const idpCurrent = user?.userinfo?.current_organization || user?.userinfo?.currentOrganization;
  if (!Array.isArray(keys) && idpCurrent && claim.id && String(idpCurrent.id) === String(claim.id)) keys = user?.roles;
  return new Set((Array.isArray(keys) ? keys : []).map(String));
}

/** True when the HR admin guard (requireHRAdmin) would admit this user. */
function isHRAdmin(user) {
  return canManagePayroll(user);
}

/**
 * Everything the run service needs about the caller. `roles` are the
 * approval-level roles this actor can act as.
 */
function describeActor(req) {
  const user = req.session?.user || null;
  const userRole = getUserRole(user);
  const orgRole = organizationRole(user);
  const hrAdmin = isHRAdmin(user);
  const canApprove = hasPermission(userRole, 'payrollrun:approve', user);
  const canViewAll = hrAdmin || (hasPermission(userRole, 'payrollrun:view', user) && hasPermission(userRole, 'payslip:view:all', user));
  const finance = roleKeys(user).has(FINANCE_ROLE_KEY) && canApprove;
  // Phase 5: downloads (bank file, schedules, register, payslips, reports)
  // need report:export; marking paid needs payrollrun:execute (or the run's
  // final approval level, decided per run in PayRunOutputService).
  const canExport = hrAdmin || hasPermission(userRole, 'report:export', user);
  const canExecute = hrAdmin && hasPermission(userRole, 'payrollrun:execute', user);
  const roles = new Set();
  if (hrAdmin) {
    roles.add('hr_manager');
    if (ADMIN_ROLES.has(orgRole)) roles.add(orgRole);
  }
  if (finance) roles.add('payroll_finance');
  return {
    organizationId: req.currentOrganization?.id || req.session?.currentOrganizationId || null,
    userId: user?.sub || user?.id || null,
    name: user?.name || user?.email || '',
    orgRole,
    isHRAdmin: hrAdmin,
    isOrganizationAdmin: hrAdmin && ADMIN_ROLES.has(orgRole),
    // Approval rules and file layouts: an owner or admin, with or without access to pay.
    canConfigure: ADMIN_ROLES.has(orgRole) && canConfigurePayroll(user),
    isFinance: finance,
    canApprove,
    canView: canViewAll,
    canExport: canViewAll && canExport,
    canExecute,
    roles: [...roles],
  };
}

module.exports = {
  describeActor,
  isHRAdmin,
  roleKeys,
  FINANCE_ROLE_KEY,
  LEVEL_ROLES,
};
