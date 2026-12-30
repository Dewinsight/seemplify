const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

test('Payroll uses the Time service and the same required signing secret', () => {
    const compose = fs.readFileSync(path.join(__dirname, 'core-apps.compose.yml'), 'utf8');
    const service = name => compose.split('  ' + name + ':')[1].split(/\n  [\w-]+:/)[0];
    const payroll = service('payroll-backend');
    const time = service('time-backend');
    const key = '${TIME_INTERNAL_SECRET:?required}';
    assert.ok(time.includes('INTERNAL_SERVICE_SECRET: ' + key));
    assert.ok(payroll.includes('PRESENCE_REPORTER_SERVICE_SECRET: ' + key));
    assert.ok(payroll.includes('TIME_ATTENDANCE_PRESENCE_URL: http://time-backend:5010/api/internal/v1/presence'));
});

test('Payroll signs a session with server-selected identity and forwards the response', async t => {
    const router = require('../../payroll/backend/routes/presenceReporter');
    const handler = router.stack.find(layer => layer.route?.path === '/sessions').route.stack[0].handle;
    const env = { ...process.env };
    t.after(() => { process.env = env; });
    delete process.env.INTERNAL_SERVICE_SECRET;
    process.env.NODE_ENV = 'production';
    process.env.PRESENCE_REPORTER_SERVICE_SECRET = crypto.randomBytes(32).toString('hex');
    process.env.TIME_ATTENDANCE_PRESENCE_URL = 'http://time-backend:5010/api/internal/v1/presence';
    const fetch = t.mock.method(global, 'fetch', async () => new Response('{}', { status: 201 }));
    const req = { session: { user: { sub: 'staff' } }, currentOrganization: { id: 'org' },
        body: { clientSessionId: 'browser', userId: 'other', organizationId: 'other' } };
    const res = { status(code) { this.code = code; return this; }, type() { return this; }, send() {} };
    await handler(req, res, err => { throw err; });
    const [url, options] = fetch.mock.calls[0].arguments;
    assert.equal(url, process.env.TIME_ATTENDANCE_PRESENCE_URL + '/sessions');
    assert.deepEqual(JSON.parse(options.body), { appId: 'payroll', organizationId: 'org', userId: 'staff', clientSessionId: 'browser' });
    const expected = crypto.createHmac('sha256', process.env.PRESENCE_REPORTER_SERVICE_SECRET)
        .update(options.headers['x-service-timestamp'] + '.' + options.body).digest('hex');
    assert.equal(options.headers['x-service-signature'], 'sha256=' + expected);
    assert.equal(res.code, 201);
});
