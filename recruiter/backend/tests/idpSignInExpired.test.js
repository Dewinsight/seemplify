'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');

const PASS = { good: 'synthetic-good', old: 'synthetic-old', down: 'synthetic-down' };
let user;
let server;
let User;
let getUserOrganizations;
const originals = {};

test.before(async () => {
  server = http.createServer((req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (req.method === 'POST') {
        if (body.includes('renewable')) return reply(200, { access_token: PASS.good, expires_in: 3600 });
        if (body.includes('unreachable')) return reply(503, { error: 'temporarily_unavailable' });
        return reply(400, { error: 'invalid_grant' });
      }
      const pass = String(req.headers.authorization || '').replace('Bearer ', '');
      if (pass === PASS.good) return reply(200, { organizations: [] });
      if (pass === PASS.down) return reply(503, { error: 'down' });
      return reply(401, { error: 'invalid_token' });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  process.env.IDP_API_BASE_URL = base;
  process.env.OIDC_ISSUER = base;
  process.env.OIDC_CLIENT_ID ||= 'synthetic-client';
  process.env.OIDC_CLIENT_SECRET ||= 'synthetic-value';

  User = require('../models/User');
  ({ getUserOrganizations } = require('../controllers/organizationController'));
  originals.findById = User.findById;
  User.findById = () => {
    const query = Promise.resolve(user);
    for (const step of ['select', 'populate', 'lean']) query[step] = () => query;
    return query;
  };
});

test.after(async () => {
  if (User) User.findById = originals.findById;
  await new Promise((resolve) => server.close(resolve));
});

async function load(fields) {
  user = {
    _id: '507f191e810c19729de86100', id: '507f191e810c19729de86100', email: 'synthetic@example.test',
    organizationMemberships: [], recruiterAuthorizedOrganizations: [],
    saves: 0, async save() { this.saves += 1; return this; },
    ...fields
  };
  const result = { status: 200, body: null };
  await getUserOrganizations({ user: { id: user.id }, query: {}, get: () => '' }, {
    status(code) { result.status = code; return this; },
    json(body) { result.body = body; return this; }
  });
  return result;
}

test('an expired pass asks the person to sign in again, not to wait for an outage', async () => {
  const result = await load({ idpAccessToken: PASS.old, idpTokenExpiry: new Date(Date.now() - 1000) });
  assert.equal(result.status, 401);
  assert.equal(result.body.code, 'idp_auth_required');
});

test('a missing pass asks the person to sign in again', async () => {
  const result = await load({});
  assert.equal(result.status, 401);
  assert.equal(result.body.code, 'idp_auth_required');
});

test('a refused renewal asks the person to sign in again', async () => {
  const result = await load({ idpAccessToken: PASS.old, idpRefreshToken: 'refused', idpTokenExpiry: new Date(0) });
  assert.equal(result.status, 401);
  assert.equal(result.body.code, 'idp_auth_required');
});

test('a real outage is still reported as an outage', async () => {
  for (const fields of [
    { idpAccessToken: PASS.down },
    { idpAccessToken: PASS.old, idpRefreshToken: 'unreachable', idpTokenExpiry: new Date(0) }
  ]) {
    const result = await load(fields);
    assert.equal(result.status, 503);
    assert.equal(result.body.code, 'idp_unavailable');
  }
});

test('an expired pass is renewed quietly when it can be', async () => {
  user = { idpAccessToken: PASS.old, idpRefreshToken: 'renewable', idpTokenExpiry: new Date(0), saves: 0, async save() { this.saves += 1; } };
  const { getOrganization } = require('../services/idpService');
  assert.deepEqual(await getOrganization('synthetic-org', 'synthetic-user'), { organizations: [] });
  assert.equal(user.idpAccessToken, PASS.good);
  assert.equal(user.saves, 1);
});
