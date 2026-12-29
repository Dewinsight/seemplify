// Employees live in Seemplify Identity. Recruiter reads them, and asks for
// promotions and transfers, through Identity's signed employee-records API.
const { callIdentity } = require('./idpMembershipLifecycleService');

function requireLinkedOrganization(organization) {
  if (organization?.idpOrganizationId) return String(organization.idpOrganizationId);
  throw Object.assign(new Error('This organization is not linked to Seemplify Identity yet'), { statusCode: 409 });
}

const call = (operation, organization, body = {}) => callIdentity(
  `/api/internal/v1/employees/${operation}`,
  { ...body, organizationId: requireLinkedOrganization(organization) }
);

const listEmployees = (organization, { subjectIds, status } = {}) => call('directory', organization, { subjectIds, status });

async function findEmployee(organization, employeeId) {
  const { employees, teams } = await listEmployees(organization, { subjectIds: [String(employeeId)] });
  return { employee: employees?.[0] || null, teams: teams || [] };
}

const requestEmploymentChange = (organization, change) => call('employment-change', organization, change);
const cancelEmploymentChange = (organization, idempotencyKey) => call('employment-change/cancel', organization, { idempotencyKey });

module.exports = { cancelEmploymentChange, findEmployee, listEmployees, requestEmploymentChange };
