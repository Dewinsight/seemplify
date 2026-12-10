// CodeQL js/missing-token-validation #3136: the payroll API refuses writes that
// ride on the session cookie from an origin it does not trust. Synthetic data.
const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');

const {
  DEVELOPMENT_ORIGINS,
  PRODUCTION_ORIGINS,
  getAllowedOrigins,
  isAllowedOrigin,
  normalizeOrigin,
} = require('../../config/allowedOrigins');
const { getSessionCookieOptions } = require('../../config/sessionCookie');
const { createCsrfOriginGuard, isExemptPath } = require('../../middleware/csrfOriginGuard');

const SESSION_COOKIE = 'connect.sid=s%3Asynthetic-session.signature';
const REFUSAL = {
  error: 'This request came from a page that is not allowed to change payroll data.',
  code: 'CSRF_ORIGIN_REJECTED',
};

async function listen(app) {
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

describe('allowed origins', () => {
  test('production trusts the Seemplify payroll origins and its FRONTEND_URL, not localhost', () => {
    const origins = getAllowedOrigins({ NODE_ENV: 'production', FRONTEND_URL: 'https://payroll.seemplifyai.com' });
    for (const origin of PRODUCTION_ORIGINS) expect(origins.has(origin)).toBe(true);
    for (const origin of DEVELOPMENT_ORIGINS) expect(origins.has(origin)).toBe(false);
    expect(origins.has('https://payroll.seemplifyai.com')).toBe(true);
  });

  test('development adds the local and E2E ports (5006/5007 on localhost and 127.0.0.1)', () => {
    const origins = getAllowedOrigins({ NODE_ENV: 'development' });
    for (const origin of ['http://localhost:5007', 'http://127.0.0.1:5007', 'http://localhost:5006', 'http://127.0.0.1:5006']) {
      expect(origins.has(origin)).toBe(true);
    }
  });

  test('FRONTEND_URL and PAYROLL_ALLOWED_ORIGINS are normalised to origins and added', () => {
    const origins = getAllowedOrigins({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://payroll-dev.example.test/some/path/',
      PAYROLL_ALLOWED_ORIGINS: ' https://preview-1.example.test , not a url, ftp://files.example.test,',
    });
    expect(origins.has('https://payroll-dev.example.test')).toBe(true);
    expect(origins.has('https://preview-1.example.test')).toBe(true);
    expect([...origins].some((origin) => origin.startsWith('ftp:'))).toBe(false);
  });

  test('the Netlify wildcard is gone: only the registered Netlify origin is trusted', () => {
    const origins = getAllowedOrigins({ NODE_ENV: 'production' });
    expect(isAllowedOrigin('https://smarthr-payroll.netlify.app', origins)).toBe(true);
    expect(isAllowedOrigin('https://attacker-site.netlify.app', origins)).toBe(false);
    expect([...origins].filter((origin) => origin.endsWith('.netlify.app'))).toEqual(['https://smarthr-payroll.netlify.app']);
  });

  test('matching is exact: no sibling hosts, look-alikes, paths, trailing slashes or null', () => {
    const origins = getAllowedOrigins({ NODE_ENV: 'production' });
    expect(isAllowedOrigin('https://payroll.seemplifyai.com', origins)).toBe(true);
    for (const origin of [
      'https://evil.seemplifyai.com',
      'https://payroll.seemplifyai.com.evil.test',
      'http://payroll.seemplifyai.com',
      'https://payroll.seemplifyai.com/',
      'https://payroll.seemplifyai.com/admin',
      'https://PAYROLL.seemplifyai.com',
      'null',
      '',
    ]) {
      expect(`${origin}: ${isAllowedOrigin(origin, origins)}`).toBe(`${origin}: false`);
    }
  });

  test('normalizeOrigin keeps http(s) origins only', () => {
    expect(normalizeOrigin('https://payroll.seemplifyai.com/x?y=1')).toBe('https://payroll.seemplifyai.com');
    expect(normalizeOrigin('http://127.0.0.1:5007')).toBe('http://127.0.0.1:5007');
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeOrigin(undefined)).toBeNull();
  });
});

describe('session cookie attributes', () => {
  test('production: HttpOnly, Secure, SameSite=Lax, host-only, 24 h', () => {
    expect(getSessionCookieOptions({ NODE_ENV: 'production' })).toEqual({
      secure: true, httpOnly: true, sameSite: 'lax', maxAge: 24 * 60 * 60 * 1000,
    });
  });

  test('development keeps SameSite=Lax and drops Secure for plain-HTTP localhost', () => {
    const options = getSessionCookieOptions({ NODE_ENV: 'development' });
    expect(options.sameSite).toBe('lax');
    expect(options.secure).toBe(false);
    expect(options).not.toHaveProperty('domain');
  });

  test('server.js uses these options and mounts the guard after cookie-parser, with no allow-all CORS', () => {
    const source = fs.readFileSync(path.join(__dirname, '../../server.js'), 'utf8');
    expect(source).toMatch(/cookie: getSessionCookieOptions\(\)/);
    const cookieParserAt = source.indexOf('app.use(cookieParser())');
    const guardAt = source.indexOf("app.use('/api', createCsrfOriginGuard({ allowedOrigins }))");
    const sessionAt = source.indexOf('app.use(session(');
    expect(cookieParserAt).toBeGreaterThan(-1);
    expect(guardAt).toBeGreaterThan(cookieParserAt);
    expect(sessionAt).toBeGreaterThan(guardAt);
    expect(source).not.toMatch(/Allow for now/);
    expect(source).not.toMatch(/endsWith\('\.netlify\.app'\)/);
  });
});

describe('CSRF origin guard', () => {
  let server;
  let baseUrl;
  const warnings = [];

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use(cookieParser());
    const allowedOrigins = getAllowedOrigins({ NODE_ENV: 'production', FRONTEND_URL: 'https://payroll.seemplifyai.com' });
    app.use('/api', createCsrfOriginGuard({ allowedOrigins, logger: { warn: (line) => warnings.push(line) } }));
    app.all('/api/*', (req, res) => res.json({ ok: true, method: req.method }));
    ({ server, baseUrl } = await listen(app));
  });

  afterAll(async () => {
    await close(server);
  });

  beforeEach(() => {
    warnings.length = 0;
  });

  const send = (method, url, headers = {}) => fetch(`${baseUrl}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: method === 'GET' ? undefined : '{}',
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s with the session cookie from the payroll frontend is allowed', async (method) => {
    const res = await send(method, '/api/payroll/runs', { Cookie: SESSION_COOKIE, Origin: 'https://payroll.seemplifyai.com' });
    expect(res.status).toBe(200);
  });

  test.each(['POST', 'PUT', 'PATCH', 'DELETE'])('%s with the session cookie from another site is refused', async (method) => {
    const res = await send(method, '/api/payroll/runs', { Cookie: SESSION_COOKIE, Origin: 'https://attacker.example.test' });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(REFUSAL);
  });

  test('a sibling seemplifyai.com host (same-site) is refused', async () => {
    const res = await send('POST', '/api/payroll/profiles/syn-user', { Cookie: SESSION_COOKIE, Origin: 'https://other-app.seemplifyai.com' });
    expect(res.status).toBe(403);
  });

  test('Origin: null (sandboxed frame, data: URL) is refused', async () => {
    const res = await send('POST', '/api/payroll/runs', { Cookie: SESSION_COOKIE, Origin: 'null' });
    expect(res.status).toBe(403);
  });

  test('a classic HTML form POST from another site is refused', async () => {
    const res = await fetch(`${baseUrl}/api/payroll/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: SESSION_COOKIE, Origin: 'https://attacker.example.test' },
      body: 'month=1&year=2026',
    });
    expect(res.status).toBe(403);
  });

  test('a made-up bearer does not get a cookie request through', async () => {
    const res = await send('POST', '/api/payroll/runs', {
      Cookie: SESSION_COOKIE, Origin: 'https://attacker.example.test', Authorization: 'Bearer synthetic-fake',
    });
    expect(res.status).toBe(403);
  });

  test('without the session cookie (bearer-only) the origin is not checked', async () => {
    const res = await send('POST', '/api/payroll/runs', { Origin: 'https://attacker.example.test', Authorization: 'Bearer synthetic-token' });
    expect(res.status).toBe(200);
  });

  test('another cookie with a similar name is not the session cookie', async () => {
    const res = await send('POST', '/api/payroll/runs', { Cookie: 'connect.sidx=1; theme=dark', Origin: 'https://attacker.example.test' });
    expect(res.status).toBe(200);
  });

  test.each([
    '/api/webhooks/idp',
    '/api/integrations/v1/time-attendance/timesheets',
  ])('the signed route %s is exempt even with a cookie and a foreign origin', async (url) => {
    const res = await send('POST', url, { Cookie: SESSION_COOKIE, Origin: 'https://attacker.example.test' });
    expect(res.status).toBe(200);
  });

  test('look-alike paths are not exempt', async () => {
    expect(isExemptPath('/api/webhooksevil')).toBe(false);
    expect(isExemptPath('/api/integrations/v1/time-attendance-evil/x')).toBe(false);
    expect(isExemptPath('/api/webhooks')).toBe(true);
    const res = await send('POST', '/api/webhooksevil', { Cookie: SESSION_COOKIE, Origin: 'https://attacker.example.test' });
    expect(res.status).toBe(403);
  });

  test('safe methods are never checked', async () => {
    const res = await send('GET', '/api/payroll/runs', { Cookie: SESSION_COOKIE, Origin: 'https://attacker.example.test' });
    expect(res.status).toBe(200);
  });

  test.each([
    ['cross-site', 403],
    ['same-site', 403],
    ['same-origin', 200],
    ['none', 200],
  ])('no Origin, Sec-Fetch-Site: %s -> %i', async (site, status) => {
    const res = await send('POST', '/api/payroll/runs', { Cookie: SESSION_COOKIE, 'Sec-Fetch-Site': site });
    expect(res.status).toBe(status);
  });

  test('no Origin and no Sec-Fetch-Site (non-browser client holding the cookie) passes', async () => {
    const res = await send('POST', '/api/payroll/runs', { Cookie: SESSION_COOKIE });
    expect(res.status).toBe(200);
  });

  test('an allowed Origin wins over a cross-site Sec-Fetch-Site only when Origin is on the list', async () => {
    const res = await send('POST', '/api/payroll/runs', {
      Cookie: SESSION_COOKIE, Origin: 'https://payroll.seemplifyai.com', 'Sec-Fetch-Site': 'same-site',
    });
    expect(res.status).toBe(200);
  });

  test('the refusal logs only the origin host: no cookie, path, user or token', async () => {
    await send('POST', '/api/payroll/profiles/syn-user-42', {
      Cookie: SESSION_COOKIE, Origin: 'https://attacker.example.test:8443', Authorization: 'Bearer synthetic-secret',
    });
    expect(warnings).toEqual(['Refused a cross-site payroll write (attacker.example.test:8443).']);
    const logged = warnings.join('\n');
    for (const leak of ['synthetic-session', 'syn-user-42', 'synthetic-secret', 'profiles']) {
      expect(logged).not.toContain(leak);
    }
  });
});
