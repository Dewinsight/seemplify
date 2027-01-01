const mockVerify = jest.fn();
jest.mock('../services/idpSubscriptionService', () => ({ verifySubscriptionAccess: mockVerify, getSubscriptionRequiredUrl: jest.fn() }));
const mockUserInfo = jest.fn(async () => ({ organizations: [{ id: 'org-b', name: 'Synthetic B' }] }));
jest.mock('../config/oidc', () => ({ getUserInfo: mockUserInfo }));
jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
const router = require('../routes/auth');

const route = router.stack.find((layer) => layer.route?.path === '/switch-organization').route;
const handler = route.stack[route.stack.length - 1].handle;
const organization = { id: 'org-b', name: 'Synthetic B' };

async function switchCompany() {
  const user = { email: 'synthetic@example.test', accessToken: 'synthetic', organizations: [organization] };
  const result = { status: 200 };
  let done;
  const finished = new Promise((resolve) => { done = resolve; });
  const res = { status(code) { result.status = code; return this; }, json(body) { result.body = body; done(); return this; } };
  handler({ body: { organizationId: 'org-b' }, headers: { authorization: 'Bearer synthetic' }, user, session: { user } }, res, done);
  await finished;
  return result;
}

beforeEach(() => {
  for (const method of ['log', 'error']) jest.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());
afterAll(() => jest.useRealTimers());

test('an expired pass asks for a new sign-in instead of denying the company', async () => {
  mockVerify.mockResolvedValue({ allowed: false, reason: 'verification_failed', status: 401 });
  const result = await switchCompany();
  expect(result.status).toBe(401);
  expect(result.body.code).toBe('SIGN_IN_EXPIRED');
});

test.each([
  { allowed: false, reason: 'no_subscription' },
  { allowed: false, reason: 'verification_failed', status: 403 },
  { allowed: false, reason: 'verification_failed', status: 503 },
])('access is still refused for %o', async (check) => {
  mockVerify.mockResolvedValue(check);
  const result = await switchCompany();
  expect(result.status).toBe(403);
  expect(result.body.code).toBe('SUBSCRIPTION_REQUIRED');
});

test('an allowed company still opens', async () => {
  mockVerify.mockResolvedValue({ allowed: true });
  expect((await switchCompany()).status).toBe(200);
});

test('an expired pass found while reading the person asks for a new sign-in', async () => {
  mockUserInfo.mockRejectedValueOnce(Object.assign(new Error('invalid_token'), { error: 'invalid_token', response: { statusCode: 401 } }));
  const result = await switchCompany();
  expect(result.status).toBe(401);
  expect(result.body.code).toBe('SIGN_IN_EXPIRED');
});
