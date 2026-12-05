const express = require('express');
const clockRouter = require('../routes/clock');

const { createMissedClockOutLimiter, createMissedClockOutPreAuthLimiter } = clockRouter._test;

async function withServer(app, run) {
    const server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    try {
        return await run(`http://127.0.0.1:${server.address().port}`);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
}

function appWith(limiter, userId) {
    const app = express();
    app.use((req, _res, next) => {
        const header = req.headers['x-test-user'];
        if (header || userId) req.user = { id: header || userId };
        next();
    });
    app.post('/missed-clock-out/:entryId', limiter, (_req, res) => res.json({ ok: true }));
    return app;
}

describe('missed clock-out rate limiting', () => {
    test('returns a JSON 429 after the per-user limit', async () => {
        const app = appWith(createMissedClockOutLimiter({ limit: 2 }));
        await withServer(app, async (base) => {
            const post = (user) => fetch(`${base}/missed-clock-out/abc`, { method: 'POST', headers: { 'x-test-user': user } });
            expect((await post('u1')).status).toBe(200);
            expect((await post('u1')).status).toBe(200);
            const limited = await post('u1');
            expect(limited.status).toBe(429);
            expect(await limited.json()).toMatchObject({ code: 'RATE_LIMITED' });
            expect(limited.headers.get('ratelimit-policy')).toBeTruthy();
            expect(limited.headers.get('x-ratelimit-limit')).toBeNull();
            // Another user is counted separately.
            expect((await post('u2')).status).toBe(200);
        });
    });

    test('the pre-auth limiter keys by IP', async () => {
        const app = appWith(createMissedClockOutPreAuthLimiter({ limit: 1 }));
        await withServer(app, async (base) => {
            const post = () => fetch(`${base}/missed-clock-out/abc`, { method: 'POST' });
            expect((await post()).status).toBe(200);
            expect((await post()).status).toBe(429);
        });
    });

    test('the route lists the limiter first, and the pre-auth limiter runs before auth', () => {
        const route = clockRouter.stack.find(layer => layer.route?.path === '/missed-clock-out/:entryId');
        expect(route.route.stack[0].handle).toBe(clockRouter._test.missedClockOutLimiter);
        expect(route.route.stack.length).toBe(2);
        const names = clockRouter.stack.map(layer => layer.name);
        const preAuth = clockRouter.stack.findIndex(layer => layer.regexp?.test('/missed-clock-out') && !layer.route && layer.name !== 'requireAuth');
        expect(preAuth).toBeGreaterThanOrEqual(0);
        expect(preAuth).toBeLessThan(names.indexOf('requireAuth'));
    });
});
