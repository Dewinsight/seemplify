const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createPersonLimiter } = require('../middleware/rateLimiter');

test('each signed-in person has their own request limit', async () => {
  const app = express();
  app.use((req, _res, next) => { req.session = { user: { sub: req.get('x-person') } }; next(); });
  app.get('/', createPersonLimiter({ max: 2 }), (_req, res) => res.json({}));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const ask = person => fetch(`http://127.0.0.1:${server.address().port}/`, { headers: { 'x-person': person } });
    assert.deepEqual([(await ask('ada')).status, (await ask('ada')).status], [200, 200]);
    const refused = await ask('ada');
    assert.equal(refused.status, 429);
    assert.equal((await refused.json()).code, 'RATE_LIMITED');
    assert.equal((await ask('ben')).status, 200);
  } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
});

test('goal periods are limited before anything else', () => {
  assert.equal(typeof require('../routes/goalPeriods').stack[0].handle.resetKey, 'function');
});
