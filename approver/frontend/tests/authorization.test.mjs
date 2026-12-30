import test from 'node:test';
import assert from 'node:assert/strict';
import { hasAnyCapability } from '../src/utils/access.ts';

const review = ['dashboard.review'];
const local = { permissions: [{ department: 'a', roles: ['ExecutiveApprover'] }] };

test('central permissions override stale local roles, including empty grants', () => {
    for (const capabilities of [[], ['projects.submit']]) {
        const org = { ...local, isAdmin: true, centralAuthorization: true, capabilities };
        assert.equal(hasAnyCapability(org, review, 'a'), false);
    }
});

test('central reviewers and role managers retain access', () => {
    for (const grant of ['dashboard.review', 'roles.manage']) {
        assert.equal(hasAnyCapability({ centralAuthorization: true, capabilities: [grant] }, review), true);
    }
});

test('legacy roles remain department scoped', () => {
    assert.equal(hasAnyCapability(local, review, 'a'), true);
    assert.equal(hasAnyCapability(local, review, 'b'), false);
});
