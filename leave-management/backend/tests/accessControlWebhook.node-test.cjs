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

test('the IdP webhook route drops Leave sessions on organization.access_control.updated', async () => {
  const backend = path.resolve(__dirname, '..');
  const stub = (relative, exports) => {
    const resolved = require.resolve(path.join(backend, relative));
    require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
  };
  const invalidated = [];
  stub('services/sessionStore.js', {
    invalidateOrganizationSessions: async (organizationId) => { invalidated.push(organizationId); return 2; },
    invalidateUserSessions: async () => 0,
  });
  stub('services/idpWebhookSecurity.js', { verifyIdpWebhook: () => ({ ok: true }) });
  const receipts = [];
  stub('services/idpWebhookReceiptService.js', {
    claimIdpWebhookEvent: async () => ({ claimed: true, duplicate: false }),
    markIdpWebhookProcessed: async () => receipts.push('processed'),
    markIdpWebhookFailed: async () => receipts.push('failed'),
  });
  stub('services/websocketService.js', { notifyUserLogout() {} });
  const router = require(path.join(backend, 'routes/webhooks.js'));
  const layer = router.stack.find((entry) => entry.route?.path === '/idp');
  const handlers = layer.route.stack.map((entry) => entry.handle);
  const handler = handlers[handlers.length - 1];

  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, set() {} };
  const consoleLog = console.log;
  console.log = () => {};
  try {
    await handler({ body: { eventId: 'evt-synthetic-1', event: 'organization.access_control.updated', data: { organizationId: orgA, source: 'global', action: 'schema.migrated' } } }, res);
  } finally {
    console.log = consoleLog;
  }
  assert.equal(res.statusCode, 200);
  assert.deepEqual(invalidated, [orgA]);
  assert.deepEqual(receipts, ['processed']);
});
