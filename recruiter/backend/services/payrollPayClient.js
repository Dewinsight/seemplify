// Pay belongs to Payroll. People Transitions reads one person's current basic
// salary, and hands over an approved change, through Payroll's signed API.
const axios = require('axios');
const crypto = require('crypto');

const baseUrl = () => String(process.env.PAYROLL_INTERNAL_API_URL || 'http://localhost:5006').replace(/\/$/, '');
const secret = () => process.env.PEOPLE_TRANSITIONS_SERVICE_SECRET || process.env.INTERNAL_SERVICE_SECRET || '';

async function call(operation, organization, body) {
  if (!organization?.idpOrganizationId) throw Object.assign(new Error('This organization is not linked to Seemplify Identity yet'), { statusCode: 409 });
  if (!secret() && process.env.NODE_ENV === 'production') throw Object.assign(new Error('The connection to Payroll is not configured'), { statusCode: 503 });
  // Signed exactly as it is sent.
  const serialized = JSON.stringify({ ...body, organizationId: String(organization.idpOrganizationId) });
  const timestamp = new Date().toISOString();
  try {
    const response = await axios.post(`${baseUrl()}/api/integrations/v1/people-transitions/${operation}`, serialized, {
      timeout: Number(process.env.PAYROLL_INTERNAL_API_TIMEOUT_MS || 10000),
      headers: {
        'content-type': 'application/json', 'x-service-id': 'recruiter', 'x-service-timestamp': timestamp,
        ...(secret() ? { 'x-service-signature': `sha256=${crypto.createHmac('sha256', secret()).update(`${timestamp}.${serialized}`).digest('hex')}` } : {})
      }
    });
    return response.data;
  } catch (error) {
    const answered = error.response?.data?.error;
    if (!answered) console.error('Payroll did not answer:', error.code || error.message);
    throw Object.assign(new Error(answered || 'Payroll cannot be reached right now. Try again in a few minutes.'), {
      statusCode: answered && error.response.status < 500 ? error.response.status : 502, code: error.response?.data?.code
    });
  }
}

module.exports = {
  currentPay: async (organization, userIds) => (await call('current-pay', organization, { userIds })).pay,
  requestSalaryChange: async (organization, change) => (await call('salary-change', organization, change)).request,
  salaryChangeStatus: async (organization, transitionId) => (await call('salary-change/status', organization, { transitionId })).request,
  cancelSalaryChange: async (organization, transitionId) => (await call('salary-change/cancel', organization, { transitionId })).request
};
