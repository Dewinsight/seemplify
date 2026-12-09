/**
 * CodeQL #3136 smoke on the REAL server.js: the payroll frontend still signs in
 * through OIDC and writes with its session cookie, while the same cookie from
 * another site is refused, and CORS only answers allowed origins.
 *
 * - A stub OpenID provider on 127.0.0.1 (discovery, authorize, token with an
 *   RS256 id_token and PKCE check, userinfo, JWKS, subscription verify).
 * - A standalone mongod (mongodb-memory-server) for the session store and the
 *   approval policy written through the API.
 * - Every name, id and secret is synthetic and generated per run.
 *
 * Runs with `npm run test:rs` (picked up as a *Standalone suite). Binary version
 * follows MONGOMS_VERSION (default 8.0.28).
 */
const http = require('http');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.setTimeout(180000);

const FRONTEND_ORIGIN = 'http://127.0.0.1:5007';
const ATTACKER_ORIGIN = 'https://attacker.example.test';
const ORG = { id: 'org-synthetic-csrf', name: 'Synthetic CSRF Org', role: 'owner' };
const USER = {
  sub: 'synthetic-owner-csrf',
  email: 'owner.csrf@example.test',
  name: 'Synthetic Owner',
  organizations: [ORG],
  current_organization: ORG,
  currentOrganization: ORG,
  teams: [],
};

let mongod;
let idp;
let idpUrl;
let api;
let apiUrl;
let sessionStore;
let PayrollApprovalPolicy;

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

function close(server) {
  return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => resolve(body));
  });
}

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

// Minimal OpenID provider: enough for openid-client's code + PKCE flow.
function startStubIdp({ clientId, clientSecret }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = crypto.randomBytes(8).toString('hex');
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' };
  const codes = new Map();
  const accessTokens = new Set();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, idpUrl);
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer: idpUrl,
        authorization_endpoint: `${idpUrl}/authorize`,
        token_endpoint: `${idpUrl}/token`,
        userinfo_endpoint: `${idpUrl}/userinfo`,
        jwks_uri: `${idpUrl}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
      });
    }
    if (url.pathname === '/jwks') return json(res, 200, { keys: [jwk] });
    if (url.pathname === '/authorize') {
      const p = url.searchParams;
      if (p.get('client_id') !== clientId || p.get('code_challenge_method') !== 'S256') return json(res, 400, { error: 'invalid_request' });
      const code = crypto.randomBytes(16).toString('hex');
      codes.set(code, { nonce: p.get('nonce'), challenge: p.get('code_challenge'), redirectUri: p.get('redirect_uri') });
      const back = new URL(p.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', p.get('state'));
      res.writeHead(302, { location: back.toString() });
      return res.end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      const expected = `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}`;
      if (req.headers.authorization !== expected) return json(res, 401, { error: 'invalid_client' });
      const form = new URLSearchParams(await readBody(req));
      const grant = codes.get(form.get('code'));
      codes.delete(form.get('code'));
      const challenge = crypto.createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
      if (!grant || grant.challenge !== challenge || grant.redirectUri !== form.get('redirect_uri')) return json(res, 400, { error: 'invalid_grant' });
      const accessToken = `synthetic-at-${crypto.randomBytes(16).toString('hex')}`;
      accessTokens.add(accessToken);
      const idToken = jwt.sign({ sub: USER.sub, email: USER.email, nonce: grant.nonce }, privateKey, {
        algorithm: 'RS256', keyid: kid, issuer: idpUrl, audience: clientId, expiresIn: 300,
      });
      return json(res, 200, { access_token: accessToken, token_type: 'Bearer', expires_in: 300, id_token: idToken });
    }
    const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/, '');
    if (url.pathname === '/userinfo' || url.pathname === '/oidc/userinfo') {
      return accessTokens.has(bearer) ? json(res, 200, USER) : json(res, 401, { error: 'invalid_token' });
    }
    if (/^\/api\/organizations\/[^/]+\/subscription\/verify$/.test(url.pathname)) {
      return accessTokens.has(bearer)
        ? json(res, 200, { hasSubscription: true, status: 'active', features: { payrollManagement: true } })
        : json(res, 401, { error: 'invalid_token' });
    }
    return json(res, 404, { error: 'not_found' });
  });
  return { server, accessTokens };
}

// A tiny cookie jar: name -> value, plus the raw Set-Cookie lines for checks.
function cookieJar() {
  const values = new Map();
  const raw = [];
  return {
    raw,
    take(res) {
      for (const line of res.headers.getSetCookie()) {
        raw.push(line);
        const [pair] = line.split(';');
        const at = pair.indexOf('=');
        const name = pair.slice(0, at).trim();
        const value = pair.slice(at + 1).trim();
        if (value) values.set(name, value); else values.delete(name);
      }
    },
    header(names) {
      return [...values].filter(([name]) => !names || names.includes(name)).map(([name, value]) => `${name}=${value}`).join('; ');
    },
    has(name) { return values.has(name); },
  };
}

async function signIn() {
  const jar = cookieJar();
  const start = await fetch(`${apiUrl}/api/auth/oidc/start?returnTo=${encodeURIComponent(FRONTEND_ORIGIN)}`, { redirect: 'manual' });
  expect(start.status).toBe(302);
  jar.take(start);
  const authorize = await fetch(start.headers.get('location'), { redirect: 'manual' });
  expect(authorize.status).toBe(302);
  const callbackUrl = authorize.headers.get('location');
  expect(callbackUrl.startsWith(`${apiUrl}/api/auth/oidc/callback?`)).toBe(true);
  // A top-level GET navigation back from the IdP: the browser sends the OIDC cookies.
  const callback = await fetch(callbackUrl, { redirect: 'manual', headers: { Cookie: jar.header(['oidc_state', 'oidc_verifier']), 'Sec-Fetch-Site': 'same-site' } });
  jar.take(callback);
  return { jar, callback };
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create({ binary: { version: process.env.MONGOMS_VERSION || '8.0.28' } });
  const clientId = 'payroll-management-synthetic';
  const clientSecret = crypto.randomBytes(24).toString('hex');
  const stub = startStubIdp({ clientId, clientSecret });
  idp = stub.server;
  idpUrl = await listen(idp);

  Object.assign(process.env, {
    MONGODB_URI: mongod.getUri('payroll-csrf-smoke'),
    IDP_ISSUER_URL: idpUrl,
    OIDC_CLIENT_ID: clientId,
    OIDC_CLIENT_SECRET: clientSecret,
    FRONTEND_URL: FRONTEND_ORIGIN,
    SESSION_SECRET: crypto.randomBytes(24).toString('hex'),
    JWT_SECRET: crypto.randomBytes(24).toString('hex'),
  });

  // Capture the session store server.js creates, to close it at the end.
  const sessionStoreService = require('../sessionStore');
  const realInit = sessionStoreService.initSessionStore;
  jest.spyOn(sessionStoreService, 'initSessionStore').mockImplementation((store) => { sessionStore = store; realInit(store); });

  const { app } = require('../../server');
  PayrollApprovalPolicy = require('../../models/PayrollApprovalPolicy');
  await mongoose.connect(process.env.MONGODB_URI);
  await PayrollApprovalPolicy.init();
  api = http.createServer(app);
  apiUrl = await listen(api);
  process.env.OIDC_REDIRECT_URI = `${apiUrl}/api/auth/oidc/callback`;
});

afterAll(async () => {
  await close(api);
  await close(idp);
  if (sessionStore?.close) await sessionStore.close();
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

describe('payroll OIDC session and CSRF origin check (real server.js)', () => {
  let jar;

  test('the OIDC flow signs in and sets a host-only, HttpOnly, SameSite=Lax session cookie', async () => {
    const result = await signIn();
    jar = result.jar;
    expect(result.callback.status).toBe(302);
    expect(result.callback.headers.get('location')).toMatch(new RegExp(`^${FRONTEND_ORIGIN.replace(/[.]/g, '\\.')}#access_token=synthetic-at-`));
    expect(jar.has('connect.sid')).toBe(true);
    const sessionCookie = jar.raw.find((line) => line.startsWith('connect.sid='));
    expect(sessionCookie).toMatch(/;\s*HttpOnly/i);
    expect(sessionCookie).toMatch(/;\s*SameSite=Lax/i);
    expect(sessionCookie).toMatch(/;\s*Path=\//i);
    expect(sessionCookie).not.toMatch(/;\s*Domain=/i);
  });

  test('the cookie alone reads the signed-in user', async () => {
    const res = await fetch(`${apiUrl}/api/auth/me`, { headers: { Cookie: jar.header(['connect.sid']), Origin: FRONTEND_ORIGIN } });
    expect(res.status).toBe(200);
    const { user } = await res.json();
    expect(user.id).toBe(USER.sub);
    expect(user).not.toHaveProperty('accessToken');
  });

  test('CORS answers the payroll frontend, and not another site', async () => {
    const preflight = (origin) => fetch(`${apiUrl}/api/payroll/approval-policies`, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,authorization' },
    });
    const allowed = await preflight(FRONTEND_ORIGIN);
    expect(allowed.headers.get('access-control-allow-origin')).toBe(FRONTEND_ORIGIN);
    expect(allowed.headers.get('access-control-allow-credentials')).toBe('true');
    const foreign = await preflight(ATTACKER_ORIGIN);
    expect(foreign.headers.get('access-control-allow-origin')).toBeNull();
    const netlify = await preflight('https://someone-else.netlify.app');
    expect(netlify.headers.get('access-control-allow-origin')).toBeNull();
  });

  test('the payroll frontend writes with its session cookie', async () => {
    const res = await fetch(`${apiUrl}/api/payroll/approval-policies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: jar.header(['connect.sid']), Origin: FRONTEND_ORIGIN, 'Sec-Fetch-Site': 'same-site' },
      body: JSON.stringify({ name: 'Synthetic policy from the frontend', levels: [{ name: 'L1', roles: ['owner'], minimumApprovals: 1 }] }),
    });
    expect(res.status).toBe(201);
    expect(await PayrollApprovalPolicy.countDocuments({ organizationId: ORG.id })).toBe(1);
  });

  test('the same cookie from another site is refused before anything is written', async () => {
    for (const body of [
      { headers: { 'Content-Type': 'application/json', Origin: ATTACKER_ORIGIN, 'Sec-Fetch-Site': 'cross-site' }, body: JSON.stringify({ name: 'Forged JSON' }) },
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'null' }, body: 'name=Forged+form' },
      { headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-site' }, body: JSON.stringify({ name: 'Forged sibling' }) },
    ]) {
      const res = await fetch(`${apiUrl}/api/payroll/approval-policies`, {
        method: 'POST', headers: { ...body.headers, Cookie: jar.header(['connect.sid']) }, body: body.body,
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: 'This request came from a page that is not allowed to change payroll data.',
        code: 'CSRF_ORIGIN_REJECTED',
      });
    }
    expect(await PayrollApprovalPolicy.countDocuments({ organizationId: ORG.id })).toBe(1);
  });

  test('a bearer-only caller (no cookie) is not affected by the origin check', async () => {
    const accessToken = (await signIn()).callback.headers.get('location').split('#access_token=')[1];
    const res = await fetch(`${apiUrl}/api/payroll/approval-policies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}`, Origin: ATTACKER_ORIGIN },
      body: JSON.stringify({ name: 'Synthetic policy from a bearer client', levels: [{ name: 'L1', roles: ['owner'], minimumApprovals: 1 }] }),
    });
    expect(res.status).toBe(201);
    expect(await PayrollApprovalPolicy.countDocuments({ organizationId: ORG.id })).toBe(2);
  });

  test('logout from the payroll frontend still works', async () => {
    const res = await fetch(`${apiUrl}/api/auth/logout`, {
      method: 'POST', headers: { Cookie: jar.header(['connect.sid']), Origin: FRONTEND_ORIGIN },
    });
    expect(res.status).toBe(200);
    // The session is gone (wait for the store's destroy to land).
    let status = 0;
    for (let attempt = 0; attempt < 20 && status !== 401; attempt += 1) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 100));
      status = (await fetch(`${apiUrl}/api/auth/me`, { headers: { Cookie: jar.header(['connect.sid']), Origin: FRONTEND_ORIGIN } })).status;
    }
    expect(status).toBe(401);
  });
});
