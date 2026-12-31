const test = require('node:test');
const assert = require('node:assert/strict');

const servicePath = require.resolve('../services/idpSubscriptionService');
const service = require(servicePath);
let check;
service.verifySubscriptionAccess = async () => check;
const User = require('../models/User');
const router = require('../routes/user');

const route = router.stack.find((layer) => layer.route?.path === '/switch-organization').route;
const handler = route.stack[route.stack.length - 1].handle;

async function switchCompany(result) {
  check = result;
  const organization = { id: 'org-b', name: 'Synthetic B', role: 'owner', appAccess: { mode: 'all' } };
  const answer = { status: 200 };
  const res = { status(code) { answer.status = code; return this; }, json(body) { answer.body = body; return this; } };
  await handler({ body: { organizationId: 'org-b' }, headers: {}, session: { user: { email: 'synthetic@example.test', accessToken: 'synthetic', organizations: [organization] } } }, res);
  return answer;
}

test('an expired pass asks for a new sign-in instead of denying the company', async () => {
  const answer = await switchCompany({ allowed: false, reason: 'verification_failed', status: 401 });
  assert.equal(answer.status, 401);
  assert.equal(answer.body.code, 'SIGN_IN_EXPIRED');
});

test('access is still refused when Identity says no or cannot answer', async () => {
  for (const result of [
    { allowed: false, reason: 'no_subscription' },
    { allowed: false, reason: 'verification_failed', status: 403 },
    { allowed: false, reason: 'verification_failed', status: 503 }
  ]) {
    const answer = await switchCompany(result);
    assert.equal(answer.status, 403);
    assert.equal(answer.body.code, 'SUBSCRIPTION_REQUIRED');
  }
});

test('an allowed company still opens', async () => {
  const original = User.findOne;
  User.findOne = async () => ({ async save() {} });
  try {
    assert.equal((await switchCompany({ allowed: true })).status, 200);
  } finally { User.findOne = original; }
});
