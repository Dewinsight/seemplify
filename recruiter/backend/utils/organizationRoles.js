'use strict';

// Identity owns organization roles. Preserve its staff role verbatim rather
// than promoting it to a Recruiter/admin role during OIDC synchronization.
// employee/member are historical local values retained for existing records.
const IDENTITY_ORGANIZATION_ROLES = Object.freeze([
  'owner', 'admin', 'hr_manager', 'recruiter', 'interviewer', 'staff'
]);
const ORGANIZATION_MEMBERSHIP_ROLES = Object.freeze([
  ...IDENTITY_ORGANIZATION_ROLES, 'employee', 'member'
]);

module.exports = { IDENTITY_ORGANIZATION_ROLES, ORGANIZATION_MEMBERSHIP_ROLES };
