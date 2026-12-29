'use strict';

const {
  initSessionStore,
  invalidateUserSessions,
  invalidateOrganizationSessions,
} = require('../sessionStore');

describe('Payroll session store compatibility', () => {
  test('uses the connect-mongo v5 collectionP promise', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ deletedCount: 2 });
    initSessionStore({ collectionP: Promise.resolve({ deleteMany }) });

    await expect(invalidateUserSessions('user-1')).resolves.toBe(2);
    expect(deleteMany).toHaveBeenCalledTimes(1);
  });

  test('retains compatibility with a directly exposed collection', async () => {
    const deleteMany = jest.fn().mockResolvedValue({ deletedCount: 1 });
    initSessionStore({ collection: { deleteMany } });

    await expect(invalidateUserSessions('user-2')).resolves.toBe(1);
    expect(deleteMany).toHaveBeenCalledTimes(1);
  });

  test('ends only the sessions of the organization whose access changed', async () => {
    const rows = ['org-1', 'org-2'].map((id) => JSON.stringify({ user: { sub: 'user-1', organizations: [{ id }] } }));
    const deleteMany = jest.fn(async (filter) => {
      const { $regex } = filter.$or.find((entry) => entry.session?.$regex).session;
      return { deletedCount: rows.filter((row) => $regex.test(row)).length };
    });
    initSessionStore({ collection: { deleteMany } });

    await expect(invalidateOrganizationSessions('org-1')).resolves.toBe(1);
    await expect(invalidateOrganizationSessions('org')).resolves.toBe(0);
    deleteMany.mockClear();
    await expect(invalidateOrganizationSessions('')).resolves.toBe(0);
    expect(deleteMany).not.toHaveBeenCalled();
  });

  test('an access change reaches one person, the organization, or nobody here', () => {
    const { planAccessChange } = require('../../routes/webhooks');
    expect(planAccessChange({ scope: 'member', subject: 'user-1', appIds: ['payroll-management'] })).toEqual({ target: 'member', subject: 'user-1' });
    expect(planAccessChange({ scope: 'organization', appIds: ['payroll-management'] })).toEqual({ target: 'organization' });
    expect(planAccessChange({ scope: 'member', subject: 'user-1', appIds: ['leave-management'] })).toEqual({ target: 'none' });
    expect(planAccessChange({})).toEqual({ target: 'organization' });
  });
});
