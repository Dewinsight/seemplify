const assert = require('node:assert/strict');
const { test } = require('node:test');
const express = require('express');
const limits = require('../middleware/requestLimits');

// Every request here comes from one address, like an office.
async function withServer(setup, run) {
  const app = express();
  setup(app);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const status = async (path, { token, ...options } = {}) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`,
    { ...options, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers } })).status;
  try { await run(status); } finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
}

test('one signed-in person reaching the limit does not affect a colleague at the same address', async () => {
  await withServer((app) => app.get('/', limits.createSessionLimiter({ limit: 2 }), (_req, res) => res.json({})), async (status) => {
    assert.deepEqual([await status('/', { token: 'ada' }), await status('/', { token: 'ada' }), await status('/', { token: 'ada' })], [200, 200, 429]);
    assert.equal(await status('/', { token: 'ben' }), 200);
  });
});

test('requests without a sign-in go to the sign-in check, uncounted', async () => {
  await withServer((app) => app.get('/', limits.createSessionLimiter({ limit: 1 }), (_req, res) => res.status(401).json({})), async (status) => {
    for (let i = 0; i < 4; i += 1) assert.equal(await status('/'), 401);
  });
});

test('a crowd looking at one job does not close the others', async () => {
  await withServer((app) => app.get('/public/:id', limits.createPublicJobLimiter({ limit: 1 }), (_req, res) => res.json({})), async (status) => {
    assert.deepEqual([await status('/public/a'), await status('/public/a'), await status('/public/b')], [200, 429, 200]);
  });
});

test('genuine Identity events are never held back, wrongly signed ones are', async () => {
  await withServer((app) => app.post('/', limits.createWebhookLimiter({ limit: 3 }),
    (req, res) => res.status(req.get('x-signed') ? 202 : 401).json({})), async (status) => {
    const send = (signed) => status('/', { method: 'POST', headers: signed ? { 'x-signed': '1' } : {} });
    for (let i = 0; i < 8; i += 1) assert.equal(await send(true), 202);
    assert.deepEqual([await send(false), await send(false), await send(false), await send(false)], [401, 401, 401, 429]);
  });
});

// The limit must run first, because the sign-in check reads the database.
test('each router limits before it checks the sign-in', () => {
  const isLimiter = (handle) => typeof handle.resetKey === 'function';
  for (const name of ['hiring', 'employeeTransitions', 'onboarding', 'candidateLists']) {
    assert.ok(isLimiter(require(`../routes/${name}`).stack[0].handle), name);
  }
  for (const [name, method, path] of [
    ['candidate', 'get', '/export'], ['job', 'get', '/public'], ['job', 'get', '/public/:id'], ['idpLifecycleWebhook', 'post', '/'],
    ['candidatePortal', 'get', '/forms/:id/files/:fieldKey/:index'], ['candidatePortal', 'delete', '/forms/:id/files/:fieldKey/:index']
  ]) {
    const { route } = require(`../routes/${name}`).stack.find((layer) => layer.route?.path === path && layer.route.methods[method]);
    assert.ok(isLimiter(route.stack[0].handle), `${name} ${method} ${path}`);
  }
});
