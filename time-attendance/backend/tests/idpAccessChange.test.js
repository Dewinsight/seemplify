const crypto = require('crypto');

const mockLifecycle = jest.fn(async () => ({ duplicate: false }));
jest.mock('../services/lifecycleService', () => ({ processLifecycleEvent: mockLifecycle }));
const sessionStore = require('../services/sessionStore');
const router = require('../routes/webhooks');

const handler = router.stack.find((layer) => layer.route?.path === '/idp').route.stack[0].handle;
const secret = 'synthetic-secret-for-this-test-only';
let sessions;

async function send(event, data, { signature } = {}) {
    const body = { event, eventId: 'event-1', data };
    const signed = signature || crypto.createHmac('sha256', secret).update(JSON.stringify(body)).digest('hex');
    const result = {};
    const res = { status(code) { result.status = code; return this; }, json(value) { result.body = value; return this; } };
    await handler({ body, get: (name) => (name === 'x-idp-signature' ? signed : event) }, res);
    return result;
}
const left = () => sessions.map((item) => item._id);

beforeEach(() => {
    process.env.IDP_WEBHOOK_SECRET = secret;
    mockLifecycle.mockClear();
    const make = (_id, id, organizationId) => ({ _id, session: JSON.stringify({ user: { id, organizations: [{ id: organizationId }] } }) });
    sessions = [make('a1', 'user-a', 'org-1'), make('b1', 'user-b', 'org-1'), make('c2', 'user-c', 'org-2')];
    sessionStore.initSessionStore({ collection: { deleteMany: async (filter) => {
        const pattern = filter.$or.find((part) => part.session).session.$regex;
        const before = sessions.length;
        sessions = sessions.filter((item) => !pattern.test(item.session));
        return { deletedCount: before - sessions.length };
    } } });
});
afterEach(() => { delete process.env.IDP_WEBHOOK_SECRET; });

test('changing one person\'s access ends only their sessions and still updates the roster', async () => {
    const result = await send('organization.member.app_access_changed', { userId: 'user-a', organizationId: 'org-1' });
    expect(result.status).toBe(202);
    expect(left()).toEqual(['b1', 'c2']);
    expect(mockLifecycle).toHaveBeenCalledTimes(1);
});

test('a company-wide permission change ends that company\'s sessions and is acknowledged', async () => {
    const result = await send('organization.access_control.updated', { organizationId: 'org-1', scope: 'organization' });
    expect(result).toEqual({ status: 200, body: { received: true, event: 'organization.access_control.updated', eventId: 'event-1' } });
    expect(left()).toEqual(['c2']);
    expect(mockLifecycle).not.toHaveBeenCalled();
});

test('a permission change for one person ends only their sessions', async () => {
    await send('organization.access_control.updated', { organizationId: 'org-1', scope: 'member', subject: 'user-b', appIds: ['time-attendance'] });
    expect(left()).toEqual(['a1', 'c2']);
});

test('a permission change for another app leaves Time signed in', async () => {
    const result = await send('organization.access_control.updated', { organizationId: 'org-1', appIds: ['payroll-management'] });
    expect(result.status).toBe(200);
    expect(left()).toHaveLength(3);
});

test('an unsigned request ends nothing', async () => {
    const result = await send('user.session.invalidate', { userId: 'user-a' }, { signature: '0'.repeat(64) });
    expect(result.status).toBe(401);
    expect(left()).toHaveLength(3);
});

test('if sessions cannot be ended, Identity is told to try again', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    sessionStore.initSessionStore({ collection: { deleteMany: async () => { throw new Error('down'); } } });
    const result = await send('user.session.invalidate', { userId: 'user-a' });
    expect(result.status).toBe(503);
    expect(mockLifecycle).not.toHaveBeenCalled();
});
