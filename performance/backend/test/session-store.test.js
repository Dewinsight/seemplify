'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const sessionStore = require('../services/sessionStore');

test('session revocation matches the serialized connect-mongo session by stable IdP subject', async () => {
  const subject = 'idp|stable.subject+42';
  const serializedSession = JSON.stringify({
    cookie: { maxAge: 86_400_000 },
    user: { sub: subject, email: 'person@example.com' }
  });
  let receivedFilter;

  sessionStore.initSessionStore({
    collection: {
      async deleteMany(filter) {
        receivedFilter = filter;
        const serializedClause = filter.$or.find((entry) => entry.session?.$regex);
        return {
          deletedCount: serializedClause.session.$regex.test(serializedSession) ? 1 : 0
        };
      }
    }
  });

  const deleted = await sessionStore.invalidateUserSessions(subject);
  assert.equal(deleted, 1);
  assert.ok(receivedFilter.$or.some((entry) => entry.session?.$regex));
  assert.equal(
    receivedFilter.$or.find((entry) => entry.session?.$regex).session.$regex.test(
      JSON.stringify({ user: { sub: 'different-subject' } })
    ),
    false
  );
});

test('session revocation failures propagate so the durable webhook is retried', async () => {
  sessionStore.initSessionStore({
    collection: {
      async deleteMany() {
        throw new Error('temporary session database failure');
      }
    }
  });

  await assert.rejects(
    sessionStore.invalidateUserSessions('idp|stable-subject'),
    /temporary session database failure/
  );
});

test('connect-mongo 5 collectionP revokes real serialized subject matches', async () => {
  let called = false;
  sessionStore.initSessionStore({collectionP:Promise.resolve({async deleteMany(filter) {
    called = true;
    assert.ok(filter.$or.find(row => row.session?.$regex).session.$regex.test(JSON.stringify({user:{sub:'staff-1'}})));
    return {deletedCount:2};
  }})});
  assert.equal(await sessionStore.invalidateUserSessions('staff-1'),2);
  assert.equal(called,true);
});

test('claims refresh preserves serialized session data and rejects concurrent overwrite', async () => {
  const original = JSON.stringify({cookie:{maxAge:1000},user:{sub:'staff-1'},unrelated:'preserve'});
  const row={_id:'own-session',session:original};let update;
  sessionStore.initSessionStore({collectionP:Promise.resolve({
    find(filter) { assert.ok(filter.$or.some(x=>x.session?.$regex)); return {async toArray(){return [row]}} },
    async updateOne(filter, change) { assert.equal(filter.session,original);update=change;return {matchedCount:1,modifiedCount:1} }
  })});
  assert.equal(await sessionStore.updateUserTeamClaims('staff-1',{id:'team'}),1);
  const payload=JSON.parse(update.$set.session);
  assert.equal(payload.claimsNeedRefresh,true);assert.equal(payload.unrelated,'preserve');
  assert.deepEqual(payload.user,{sub:'staff-1'});assert.deepEqual(payload.pendingTeamUpdate,{id:'team'});
  sessionStore.initSessionStore({collectionP:Promise.resolve({
    find(){return {async toArray(){return [row]}}}, async updateOne(){return {matchedCount:0,modifiedCount:0}}
  })});
  await assert.rejects(sessionStore.refreshUserClaims('staff-1'),/retry the webhook/);
});

test('an access change marks only that organization\'s sessions for a refresh and keeps them open', async () => {
  const rows = ['org-1', 'org-2'].map((id, index) => ({
    _id: index, session: JSON.stringify({ user: { sub: 'person', organizations: [{ id }] }, draft: 'kept' })
  }));
  const updated = [];
  sessionStore.initSessionStore({
    collection: {
      find: (filter) => ({
        toArray: async () => rows.filter((row) => filter.$or.find((entry) => entry.session?.$regex).session.$regex.test(row.session))
      }),
      async updateOne(match, change) {
        updated.push({ id: match._id, session: JSON.parse(change.$set.session) });
        return { matchedCount: 1, modifiedCount: 1 };
      }
    }
  });

  assert.equal(await sessionStore.refreshOrganizationClaims('org-1'), 1);
  assert.equal(updated.length, 1);
  assert.equal(updated[0].id, 0);
  assert.equal(updated[0].session.claimsNeedRefresh, true);
  assert.equal(updated[0].session.draft, 'kept');
  assert.equal(await sessionStore.refreshOrganizationClaims(''), 0);
});
