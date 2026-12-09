const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

// IdP schema v7 (Leave member over-grant): Identity emits
// organization.access_control.updated after a permission policy change. Leave
// caches the permission matrix in a one-day session, so the event must drop
// every session holding claims for that organization. Synthetic data only.

const sessionStore = require('../services/sessionStore');

function fakeCollection(docs) {
  const matches = (doc, filter) => filter.$or.some((clause) => {
    const [key, expected] = Object.entries(clause)[0];
    if (key === 'session' && expected.$regex) return typeof doc.session === 'string' && expected.$regex.test(doc.session);
    const value = key.split('.').reduce((current, part) => {
      if (Array.isArray(current)) return current.map((item) => item?.[part]);
      return current?.[part];
    }, doc);
    return Array.isArray(value) ? value.includes(expected) : value === expected;
  });
  return {
    docs,
    async deleteMany(filter) {
      const before = this.docs.length;
      this.docs = this.docs.filter((doc) => !matches(doc, filter));
      return { deletedCount: before - this.docs.length };
    },
  };
}

const orgA = '64b000000000000000000a01';
const orgB = '64b000000000000000000b02';
const serialized = (orgId, sub) => JSON.stringify({
  cookie: {}, currentOrganizationId: orgId,
  user: { sub, organizations: [{ id: orgId, role: 'staff', appPermissions: { 'leave-management': ['manage_policies'] } }] },
});

test('organization session filter matches serialized and object sessions for that organization only', async () => {
  const collection = fakeCollection([
    { _id: 's1', session: serialized(orgA, 'staff-a') },
    { _id: 's2', session: serialized(orgB, 'staff-b') },
    { _id: 's3', session: { currentOrganizationId: orgA, user: { sub: 'obj-a', organizations: [{ id: orgA }] } } },
    { _id: 's4', session: { user: { sub: 'obj-b', organizations: [{ id: orgB }] } } },
    { _id: 's5', session: JSON.stringify({ user: { sub: 'multi', organizations: [{ id: orgB }, { id: orgA }] } }) },
  ]);
  sessionStore.initSessionStore({ collection });
  assert.equal(await sessionStore.invalidateOrganizationSessions(orgA), 3);
  assert.deepEqual(collection.docs.map((doc) => doc._id), ['s2', 's4']);
  assert.equal(await sessionStore.invalidateOrganizationSessions(''), 0);
  assert.equal(sessionStore.buildOrganizationSessionFilter('  '), null);
});

test('organization filter escapes the id instead of treating it as a pattern', () => {
  const filter = sessionStore.buildOrganizationSessionFilter('.*');
  const regex = filter.$or.find((clause) => clause.session).session.$regex;
  assert.equal(regex.test(serialized(orgA, 'x')), false);
  assert.equal(regex.test('{"id":".*"}'), true);
});

// The session exactly as routes/auth.js stores it after OIDC sign-in,
// serialized the way connect-mongo stores it (JSON string).
function realSession({ sub, organizations, currentOrganizationId }) {
  const userinfo = { sub, email: `${sub}@example.test`, name: 'Synthetic', organizations, currentOrganization: organizations[0] };
  return JSON.stringify({
    cookie: { originalMaxAge: 86400000, httpOnly: true, path: '/' },
    user: {
      id: sub, email: userinfo.email, name: userinfo.name, organizations, teams: [],
      currentOrganization: organizations[0], accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh',
      idToken: 'synthetic-id', tokenExpiry: 1_900_000_000, userinfo,
    },
    currentOrganizationId,
  });
}

test('filters match the real routes/auth.js session shape', async () => {
  const org = (id) => ({ id, name: `Org ${id.slice(-2)}`, role: 'staff', appPermissions: { 'leave-management': ['view_own_leaves'] } });
  const collection = fakeCollection([
    { _id: 'a-staff', session: realSession({ sub: 'sub-a-staff', organizations: [org(orgA)], currentOrganizationId: orgA }) },
    { _id: 'a-hr', session: realSession({ sub: 'sub-a-hr', organizations: [org(orgA)], currentOrganizationId: orgA }) },
    { _id: 'b-only', session: realSession({ sub: 'sub-b', organizations: [org(orgB)], currentOrganizationId: orgB }) },
    { _id: 'both-on-b', session: realSession({ sub: 'sub-both', organizations: [org(orgB), org(orgA)], currentOrganizationId: orgB }) },
  ]);
  sessionStore.initSessionStore({ collection });
  assert.equal(await sessionStore.invalidateUserSessions('sub-a-staff'), 1);
  assert.deepEqual(collection.docs.map((doc) => doc._id), ['a-hr', 'b-only', 'both-on-b']);
  assert.equal(await sessionStore.invalidateOrganizationSessions(orgA), 2);
  assert.deepEqual(collection.docs.map((doc) => doc._id), ['b-only']);
});

function loadWebhookRoute({ invalidateOrganizationSessions } = {}) {
  const backend = path.resolve(__dirname, '..');
  const stub = (relative, exports) => {
    const resolved = require.resolve(path.join(backend, relative));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  };
  const calls = { organization: [], user: [], receipts: [] };
  stub('services/sessionStore.js', {
    invalidateOrganizationSessions: invalidateOrganizationSessions
      || (async (organizationId) => { calls.organization.push(organizationId); return 2; }),
    invalidateUserSessions: async (subject) => { calls.user.push(subject); return 1; },
  });
  stub('services/idpWebhookSecurity.js', { verifyIdpWebhook: () => ({ ok: true }) });
  stub('services/idpWebhookReceiptService.js', {
    claimIdpWebhookEvent: async () => ({ claimed: true, duplicate: false }),
    markIdpWebhookProcessed: async () => calls.receipts.push('processed'),
    markIdpWebhookFailed: async () => calls.receipts.push('failed'),
  });
  stub('services/websocketService.js', { notifyUserLogout() {} });
  const routePath = require.resolve(path.join(backend, 'routes/webhooks.js'));
  delete require.cache[routePath];
  const router = require(routePath);
  const layer = router.stack.find((entry) => entry.route?.path === '/idp');
  const handlers = layer.route.stack.map((entry) => entry.handle);
  const handler = handlers[handlers.length - 1];
  const send = async (data) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, set() {} };
    const quiet = [console.log, console.error];
    console.log = () => {}; console.error = () => {};
    try {
      await handler({ body: { eventId: `evt-${Math.random()}`, event: 'organization.access_control.updated', data } }, res);
    } finally {
      [console.log, console.error] = quiet;
    }
    return res;
  };
  return { send, calls, router };
}

test('a member-scoped change signs out only that member', async () => {
  const { send, calls } = loadWebhookRoute();
  const res = await send({ organizationId: orgA, scope: 'member', subject: 'sub-a-staff', appIds: ['payroll-management', 'leave-management'], action: 'member_access.updated' });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(calls.user, ['sub-a-staff']);
  assert.deepEqual(calls.organization, []);
  assert.deepEqual(calls.receipts, ['processed']);
});

test('a role change that touches only another product signs nobody out', async () => {
  const { send, calls } = loadWebhookRoute();
  await send({ organizationId: orgA, source: 'global', scope: 'organization', appIds: ['performance-management'], action: 'role.updated' });
  await send({ organizationId: orgA, scope: 'member', subject: 'sub-a-staff', appIds: ['payroll-management'], action: 'member_access.updated' });
  await send({ organizationId: orgA, scope: 'organization', appIds: [], action: 'role_override.updated' });
  assert.deepEqual(calls.user, []);
  assert.deepEqual(calls.organization, []);
  assert.deepEqual(calls.receipts, ['processed', 'processed', 'processed']);
});

test('a Leave or Identity role change signs out the organization', async () => {
  const { send, calls } = loadWebhookRoute();
  await send({ organizationId: orgA, scope: 'organization', appIds: ['leave-management'], action: 'role_override.updated' });
  await send({ organizationId: orgB, source: 'global', scope: 'organization', appIds: ['identity'], action: 'role.updated' });
  assert.deepEqual(calls.organization, [orgA, orgB]);
  assert.deepEqual(calls.user, []);
});

test('old-shape events, role changes with unknown apps and schema.migrated are organization-wide', async () => {
  const { send, calls } = loadWebhookRoute();
  await send({ organizationId: orgA, action: 'member_access.updated', targetType: 'member', targetKey: 'acct-1' });
  await send({ organizationId: orgA, source: 'global', scope: 'organization', action: 'schema.migrated' });
  await send({ organizationId: orgA, scope: 'member', action: 'member_access.updated' });
  await send({ organizationId: orgA, source: 'global', scope: 'organization', action: 'role.deleted' });
  assert.deepEqual(calls.organization, [orgA, orgA, orgA, orgA]);
  assert.deepEqual(calls.user, []);
});

test('a failing organization invalidation returns 500 and marks the receipt failed', async () => {
  const { send, calls } = loadWebhookRoute({ invalidateOrganizationSessions: async () => { throw new Error('session store down'); } });
  const res = await send({ organizationId: orgA, scope: 'organization', appIds: ['leave-management'] });
  assert.equal(res.statusCode, 500);
  assert.deepEqual(calls.receipts, ['failed']);
});
