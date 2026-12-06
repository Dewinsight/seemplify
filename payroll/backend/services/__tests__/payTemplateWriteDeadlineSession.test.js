/**
 * QA r4 #1: the write deadline's 503 must reach the client in full while the
 * session store is frozen. express-session wraps res.end and finishes the
 * response only after store.set / store.touch returns, so timing the response
 * headers is not enough: these tests run the real express-session middleware,
 * in server.js order, against a store that stops answering, and read the
 * whole body.
 */
const express = require('express');
const session = require('express-session');
const mongoose = require('mongoose');
const payTemplateWriteDeadline = require('../../middleware/payTemplateWriteDeadline');

const LIMIT_MS = 300;
// The whole response, body included, arrives within the limit plus this.
const SLACK_MS = 400;

/** A session store that answers until frozen, then never calls back (like a paused MongoDB). */
class FreezableStore extends session.Store {
  constructor() {
    super();
    this.sessions = new Map();
    this.frozen = false;
    this.held = [];
    this.calls = { set: 0, touch: 0 };
  }

  hold(callback, answer) {
    if (this.frozen) this.held.push(() => callback(null, answer));
    else setImmediate(() => callback(null, answer));
  }

  get(sid, callback) {
    const stored = this.sessions.get(sid);
    setImmediate(() => callback(null, stored ? JSON.parse(stored) : null));
  }

  set(sid, sess, callback) {
    this.calls.set += 1;
    if (!this.frozen) this.sessions.set(sid, JSON.stringify(sess));
    this.hold(callback);
  }

  touch(sid, sess, callback) {
    this.calls.touch += 1;
    this.hold(callback);
  }

  destroy(sid, callback) {
    this.sessions.delete(sid);
    setImmediate(() => callback(null));
  }

  release() {
    this.frozen = false;
    this.held.splice(0).forEach((answer) => answer());
  }
}

let server;
let baseUrl;
let store;

beforeAll(async () => {
  store = new FreezableStore();
  const app = express();
  app.use(express.json());
  // As in server.js: deadline, then the real session middleware, then the late-answer bypass.
  app.use('/api/payroll/pay-templates', payTemplateWriteDeadline);
  app.use(session({ secret: 'synthetic-test-secret', resave: false, saveUninitialized: false, store, cookie: { maxAge: 60 * 60 * 1000 } }));
  app.use('/api/payroll/pay-templates', payTemplateWriteDeadline.skipSessionWhenLate);

  app.post('/login', (req, res) => {
    req.session.user = { id: 'hr-synthetic' };
    res.json({ ok: true });
  });
  const router = express.Router();
  // Waits on a frozen database for good: the deadline middleware has to answer.
  router.put('/hangs', () => {});
  // Answers 503 itself just before the deadline (as the service does when the
  // database is unavailable), so the middleware's own timer is not the one answering.
  router.put('/answers-503', (req, res) => {
    setTimeout(() => res.headersSent || res.status(503).json({ error: 'The payroll database did not answer in time, so your change was not saved. Try again in a moment.', code: 'PAY_TEMPLATE_UNAVAILABLE' }), Math.max(0, req.payTemplateWriteDeadline.remaining() - 50));
  });
  // Changes the session (as claims refresh can), so express-session wants store.set.
  router.post('/changes-session', (req) => { req.session.seen = Date.now(); });
  router.put('/in-time', (req, res) => {
    req.session.saved = true;
    res.json({ ok: true });
  });
  app.use('/api/payroll/pay-templates', router);
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  store.release();
  await new Promise((resolve) => server.close(resolve));
});

let previousBufferTimeout;
beforeEach(() => {
  previousBufferTimeout = mongoose.get('bufferTimeoutMS');
  mongoose.set('bufferTimeoutMS', LIMIT_MS);
  store.calls = { set: 0, touch: 0 };
});
afterEach(() => {
  store.release();
  mongoose.set('bufferTimeoutMS', previousBufferTimeout);
});

async function login() {
  const response = await fetch(`${baseUrl}/login`, { method: 'POST' });
  await response.text();
  return response.headers.get('set-cookie').split(';')[0];
}

/** Sends a request and waits for the WHOLE body; gives up (status 0) well after the bound. */
async function wholeResponse(method, path, cookie) {
  const started = Date.now();
  try {
    const response = await fetch(`${baseUrl}/api/payroll/pay-templates${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: '{}',
      signal: AbortSignal.timeout(LIMIT_MS * 8),
    });
    const text = await response.text();
    return { status: response.status, body: JSON.parse(text), elapsed: Date.now() - started };
  } catch (error) {
    return { status: 0, error: error.name, elapsed: Date.now() - started };
  }
}

describe('the write deadline 503 does not wait for a frozen session store (QA r4)', () => {
  test('a loaded session, then the store freezes: the timeout 503 arrives in full within the limit', async () => {
    const cookie = await login();
    store.frozen = true;
    const response = await wholeResponse('PUT', '/hangs', cookie);
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ code: 'PAY_TEMPLATE_UNAVAILABLE', error: expect.stringMatching(/not saved/) });
    expect(response.elapsed).toBeLessThan(LIMIT_MS + SLACK_MS);
  });

  test('the route answers 503 itself at the deadline: the body is not held for store.touch', async () => {
    const cookie = await login();
    store.frozen = true;
    const response = await wholeResponse('PUT', '/answers-503', cookie);
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/not saved/);
    expect(response.elapsed).toBeLessThan(LIMIT_MS + SLACK_MS);
    expect(store.calls.touch).toBe(0);
  });

  test('no cookie and a changed session: the 503 is not held for store.set', async () => {
    store.frozen = true;
    const response = await wholeResponse('POST', '/changes-session');
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('PAY_TEMPLATE_UNAVAILABLE');
    expect(response.elapsed).toBeLessThan(LIMIT_MS + SLACK_MS);
    expect(store.calls.set).toBe(0);
  });

  test('a write that answers in time still saves its session', async () => {
    const cookie = await login();
    store.calls = { set: 0, touch: 0 };
    const response = await wholeResponse('PUT', '/in-time', cookie);
    expect(response).toMatchObject({ status: 200, body: { ok: true } });
    expect(store.calls.set).toBe(1);
    const [stored] = [...store.sessions.values()].map((value) => JSON.parse(value)).filter((value) => value.saved);
    expect(stored).toMatchObject({ user: { id: 'hr-synthetic' }, saved: true });
  });
});
