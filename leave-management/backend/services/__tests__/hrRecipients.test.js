/**
 * Who in HR is emailed about a new pending leave request.
 * Pure-function checks of resolveHrRecipients (services/approvalRouting.js).
 */
const { resolveHrRecipients } = require('../approvalRouting');

const member = (key, role, extra = {}) => ({
  userId: `sub-${key}`,
  accountId: `acc-${key}`,
  name: key,
  email: `${key}@example.com`,
  role,
  status: 'active',
  ...extra,
});

describe('resolveHrRecipients', () => {
  test('hr_manager members of the organization, never the requester', () => {
    const directory = { memberships: [member('hr1', 'hr_manager'), member('hr2', 'hr_manager'), member('dev', 'staff'), member('boss', 'admin')] };
    expect(resolveHrRecipients(directory, 'sub-dev').map((r) => r.userEmail)).toEqual(['hr1@example.com', 'hr2@example.com']);
    expect(resolveHrRecipients(directory, 'sub-hr1').map((r) => r.userEmail)).toEqual(['hr2@example.com']);
    expect(resolveHrRecipients(directory, 'acc-hr1').map((r) => r.userEmail)).toEqual(['hr2@example.com']);
  });

  test('falls back to admins and owners when the organization has no other HR manager', () => {
    const directory = { memberships: [member('hr', 'hr_manager'), member('owner', 'owner'), member('admin', 'admin'), member('dev', 'staff')] };
    expect(resolveHrRecipients(directory, 'sub-hr').map((r) => r.userEmail)).toEqual(['owner@example.com', 'admin@example.com']);
  });

  test('skips members without email, inactive members and duplicate emails', () => {
    const directory = { memberships: [
      member('a', 'hr_manager', { email: '' }),
      member('b', 'hr_manager', { status: 'suspended' }),
      member('c', 'hr_manager'),
      member('c2', 'hr_manager', { email: 'C@example.com' }),
    ] };
    expect(resolveHrRecipients(directory, 'sub-x')).toEqual([
      { userId: 'sub-c', userName: 'c', userEmail: 'c@example.com', teamId: null, assignmentType: 'hr' },
    ]);
  });

  test('never emails someone whose Identity app access excludes Leave', () => {
    const leaveOnly = { mode: 'selected', appIds: ['leave-management'] };
    const payrollOnly = { mode: 'selected', appIds: ['payroll-management'] };
    const directory = { memberships: [
      member('hr1', 'hr_manager', { appAccess: payrollOnly }),
      member('hr2', 'hr_manager', { appAccess: leaveOnly }),
      member('hr3', 'hr_manager', { appAccess: { mode: 'all', appIds: [] } }),
    ] };
    expect(resolveHrRecipients(directory, 'sub-x').map((r) => r.userEmail)).toEqual(['hr2@example.com', 'hr3@example.com']);
  });

  test('the requester is the only HR manager: fall back to admins/owners who can use Leave', () => {
    const directory = { memberships: [
      member('hr', 'hr_manager'),
      member('admin', 'admin', { appAccess: { mode: 'selected', appIds: ['payroll-management'] } }),
      member('owner', 'owner'),
    ] };
    expect(resolveHrRecipients(directory, 'sub-hr').map((r) => r.userEmail)).toEqual(['owner@example.com']);
  });

  test('no directory (Identity unavailable): nobody extra', () => {
    expect(resolveHrRecipients(null, 'sub-dev')).toEqual([]);
    expect(resolveHrRecipients({ memberships: [member('dev', 'staff')] }, 'sub-x')).toEqual([]);
  });
});
