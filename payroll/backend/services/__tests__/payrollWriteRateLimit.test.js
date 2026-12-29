// CodeQL js/missing-rate-limiting (release PR #195): every legacy payroll write
// route reads the database in its guards, so each must sit behind the payroll
// write limiter, and the limiter must answer 429 past its budget.
const express = require('express');

// The real routers get tiny, always-on limiters so the test can reach the 429
// (the shared instances skip themselves under NODE_ENV=test).
jest.mock('../../middleware/rateLimiter', () => {
  const actual = jest.requireActual('../../middleware/rateLimiter');
  return {
    ...actual,
    payrollWriteLimiter: actual.createPayrollWriteLimiter({ max: 2, skip: () => false }),
    payrollProfileWriteLimiter: actual.createPayrollWriteLimiter({ max: 3, skip: () => false }),
  };
});

// Every request is refused by auth, so no handler touches the database: the
// only thing that can turn a 403 into a 429 is a limiter mounted before auth.
jest.mock('../../middleware/rbac', () => {
  const deny = (_req, res) => res.status(403).json({ error: 'Synthetic test: access refused.' });
  return {
    requireAuth: deny,
    requireHRAdmin: deny,
    requirePayrollSettings: deny,
    requireAnyPermission: () => deny,
    requireManager: deny,
    requirePermission: () => deny,
  };
});

const {
  createPayrollWriteLimiter,
  payrollProfileWriteLimiter,
  payrollRateLimitKey,
  payrollSettingsLimiter,
  payrollWriteLimiter,
} = require('../../middleware/rateLimiter');
const payrollRouter = require('../../routes/payroll');
const payrollCyclesRouter = require('../../routes/payrollCycles');

const FLAGGED_ROUTES = [
  [payrollRouter, 'post', '/runs'],
  [payrollRouter, 'post', '/runs/:id/recalculate'],
  [payrollRouter, 'put', '/runs/:id/work-inputs'],
  [payrollRouter, 'post', '/runs/:id/submit-for-approval'],
  [payrollRouter, 'post', '/runs/:id/approve'],
  [payrollRouter, 'post', '/runs/:id/finalize'],
  [payrollRouter, 'post', '/runs/:id/process-payment'],
  [payrollRouter, 'post', '/runs/:id/retract'],
  [payrollCyclesRouter, 'post', '/cycles'],
  [payrollCyclesRouter, 'post', '/cycles/:id/recalculate-failed'],
  [payrollCyclesRouter, 'post', '/cycles/:id/submit'],
  [payrollCyclesRouter, 'post', '/cycles/:id/approve-and-release'],
  [payrollCyclesRouter, 'post', '/cycles/:id/retract'],
  // Sweep after CodeQL #2019: the other database-backed payroll writes.
  [payrollCyclesRouter, 'post', '/cycles/preflight'],
  [payrollCyclesRouter, 'post', '/cycles/:id/reject'],
  [payrollCyclesRouter, 'post', '/cycles/:id/resend-accounting'],
  [payrollCyclesRouter, 'post', '/accounting-deliveries/:id/revoke'],
  [payrollCyclesRouter, 'post', '/approval-policies'],
  [payrollCyclesRouter, 'put', '/approval-policies/:id'],
  [payrollCyclesRouter, 'delete', '/approval-policies/:id'],
  [payrollCyclesRouter, 'post', '/accounting-contacts'],
  [payrollCyclesRouter, 'put', '/accounting-contacts/:id'],
  [payrollCyclesRouter, 'delete', '/accounting-contacts/:id'],
  [payrollCyclesRouter, 'post', '/accounting-contacts/:id/test'],
];

// Profile saves (CodeQL #2019, PUT /profiles/:userId) use their own, larger
// budget: the employees page saves every row's payroll flags in one burst.
const PROFILE_ROUTES = [
  [payrollRouter, 'put', '/profiles/:userId'],
  [payrollRouter, 'post', '/profiles/:userId/tax-preview'],
  [payrollRouter, 'post', '/profiles/sync-from-idp'],
  [payrollRouter, 'post', '/profiles/import-from-idp'],
];

// Writes that only proxy to the Identity Provider or answer 410 never touch the
// payroll database and stay unlimited here.
const UNLIMITED_WRITES = [
  [payrollRouter, 'post', '/idp/teams/:teamId/members'],
  [payrollRouter, 'post', '/idp/onboarding/assign'],
  [payrollRouter, 'post', '/idp/onboarding/members/:memberId/reminder'],
  [payrollRouter, 'patch', '/idp/onboarding/members/:memberId/status'],
  [payrollRouter, 'post', '/profiles'],
];

const WRITE_METHODS = ['post', 'put', 'patch', 'delete'];

async function listen(app) {
  const server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

function routeLayer(router, method, path) {
  return router.stack.find(layer => layer.route?.path === path && layer.route.methods[method]);
}

describe('payroll write rate limiting', () => {
  test.each(FLAGGED_ROUTES.map(([router, method, path]) => [method.toUpperCase(), path, router]))(
    '%s %s runs the payroll write limiter first',
    (method, path, router) => {
      const layer = routeLayer(router, method.toLowerCase(), path);
      expect(layer).toBeDefined();
      expect(layer.route.stack[0].handle).toBe(payrollWriteLimiter);
    }
  );

  test.each(PROFILE_ROUTES.map(([router, method, path]) => [method.toUpperCase(), path, router]))(
    '%s %s runs the payroll profile write limiter first',
    (method, path, router) => {
      const layer = routeLayer(router, method.toLowerCase(), path);
      expect(layer).toBeDefined();
      expect(layer.route.stack[0].handle).toBe(payrollProfileWriteLimiter);
    }
  );

  test.each(['compensation', 'currencies', 'employer-entities', 'salary-grades', 'tax'])(
    'every %s route runs the settings limiter first',
    (name) => {
      const router = require(`../../routes/${name}`);
      expect(router.stack[0].route).toBeUndefined();
      expect(router.stack[0].handle).toBe(payrollSettingsLimiter);
    }
  );

  test.each(['/approval-policies', '/accounting-contacts'])('GET %s runs the settings limiter first', (path) => {
    expect(routeLayer(payrollCyclesRouter, 'get', path).route.stack[0].handle).toBe(payrollSettingsLimiter);
  });

  test('every write route in both routers is either limited first or a known exception', () => {
    const covered = new Set([...FLAGGED_ROUTES, ...PROFILE_ROUTES, ...UNLIMITED_WRITES]
      .map(([, method, path]) => `${method} ${path}`));
    const writes = [payrollRouter, payrollCyclesRouter].flatMap(router => router.stack
      .filter(layer => layer.route)
      .flatMap(layer => WRITE_METHODS
        .filter(method => layer.route.methods[method])
        .map(method => ({ key: `${method} ${layer.route.path}`, first: layer.route.stack[0].handle }))));
    expect(writes.length).toBeGreaterThan(0);
    for (const { key, first } of writes) {
      expect(covered.has(key) ? key : `unlisted write route: ${key}`).toBe(key);
      const limited = first === payrollWriteLimiter || first === payrollProfileWriteLimiter;
      const exempt = UNLIMITED_WRITES.some(([, method, path]) => `${method} ${path}` === key);
      expect(`${key}: ${limited ? 'limited' : 'unlimited'}`).toBe(`${key}: ${exempt ? 'unlimited' : 'limited'}`);
    }
  });

  test('a mounted route answers 429 in the usual error shape past the limit', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/payroll', payrollCyclesRouter);
    app.use('/api/payroll', payrollRouter);
    const { server, baseUrl } = await listen(app);
    try {
      const post = path => fetch(`${baseUrl}/api/payroll${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      // One shared budget of 2 across both routers.
      expect((await post('/runs')).status).toBe(403);
      expect((await post('/cycles')).status).toBe(403);
      const limited = await post('/runs/0123456789abcdef01234567/approve');
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({
        error: 'Too many payroll requests. Please wait a minute and try again.',
        code: 'RATE_LIMITED',
      });
      expect(limited.headers.get('ratelimit-limit')).toBe('2');
      expect(limited.headers.get('x-ratelimit-limit')).toBeNull();
    } finally {
      await close(server);
    }
  });

  test('profile saves have their own budget, separate from runs and cycles (runs after the test above)', async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/payroll', payrollCyclesRouter);
    app.use('/api/payroll', payrollRouter);
    const { server, baseUrl } = await listen(app);
    try {
      const send = (method, path) => fetch(`${baseUrl}/api/payroll${path}`, {
        method, headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      // Runs after the shared-budget test, so the run/cycle budget (2) is spent.
      const cycle = await send('POST', '/approval-policies');
      expect(cycle.status).toBe(429);
      expect(cycle.headers.get('ratelimit-limit')).toBe('2');
      // Profile budget is 3 (mocked) and still whole: three saves reach auth, the fourth is limited.
      expect((await send('PUT', '/profiles/syn-user-1')).status).toBe(403);
      expect((await send('PUT', '/profiles/syn-user-2')).status).toBe(403);
      expect((await send('POST', '/profiles/syn-user-2/tax-preview')).status).toBe(403);
      const limited = await send('PUT', '/profiles/syn-user-3');
      expect(limited.status).toBe(429);
      expect(await limited.json()).toEqual({
        error: 'Too many payroll requests. Please wait a minute and try again.',
        code: 'RATE_LIMITED',
      });
      expect(limited.headers.get('ratelimit-limit')).toBe('3');
    } finally {
      await close(server);
    }
  });

  test('keys on the session user, falling back to the client address, with no PII', () => {
    expect(payrollRateLimitKey({ ip: '203.0.113.9', session: { user: { sub: 'syn-sub', id: 'syn-id', email: 'a@example.test' } } }))
      .toBe('user:syn-sub');
    expect(payrollRateLimitKey({ ip: '203.0.113.9', session: { user: { id: 'syn-id', name: 'Synthetic Name' } } }))
      .toBe('user:syn-id');
    expect(payrollRateLimitKey({ ip: '203.0.113.9' })).toBe('ip:203.0.113.9');
  });

  test('each user has their own budget', async () => {
    const limiter = createPayrollWriteLimiter({ max: 1, skip: () => false });
    const app = express();
    app.use((req, _res, next) => { req.session = { user: { sub: req.get('X-Synthetic-User') } }; next(); });
    app.post('/write', limiter, (_req, res) => res.json({ ok: true }));
    const { server, baseUrl } = await listen(app);
    try {
      const as = user => fetch(`${baseUrl}/write`, { method: 'POST', headers: { 'X-Synthetic-User': user } });
      expect((await as('syn-a')).status).toBe(200);
      expect((await as('syn-a')).status).toBe(429);
      expect((await as('syn-b')).status).toBe(200);
    } finally {
      await close(server);
    }
  });

  test('the shared limiter does not throttle the test environment', async () => {
    expect(process.env.NODE_ENV).toBe('test');
    const limiter = createPayrollWriteLimiter({ max: 1 });
    const app = express();
    app.post('/write', limiter, (_req, res) => res.json({ ok: true }));
    const { server, baseUrl } = await listen(app);
    try {
      for (let i = 0; i < 5; i += 1) {
        expect((await fetch(`${baseUrl}/write`, { method: 'POST' })).status).toBe(200);
      }
    } finally {
      await close(server);
    }
  });
});
