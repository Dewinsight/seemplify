'use strict';

/**
 * The one rule for an organization with no PayrollEngineSetting document
 * (SS-16 phase 6, spec section 11): 'legacy' when it has legacy payroll, a
 * salary-profile run or an active profile with a basic salary and no pay
 * template; otherwise 'templates' (new organizations start on templates).
 *
 * Plain MongoDB filters, no models, so the app (services/payrollEngine.js,
 * through Mongoose) and the read-only check script
 * (scripts/checkPayrollEngines.js, through the driver) share them.
 */

function legacyRunFilter(organizationId) {
  return { organizationId, engine: { $ne: 'templates' } };
}

function legacyProfileFilter(organizationId) {
  return {
    organizationId,
    basicSalary: { $gt: 0 },
    status: { $ne: 'terminated' },
    $or: [{ 'payTemplate.templateId': null }, { 'payTemplate.templateId': { $exists: false } }],
  };
}

/** 'legacy' or 'templates' from the two lookups' results. */
function engineFrom({ hasLegacyRun, hasLegacyProfile }) {
  return hasLegacyRun || hasLegacyProfile ? 'legacy' : 'templates';
}

module.exports = { legacyRunFilter, legacyProfileFilter, engineFrom };
