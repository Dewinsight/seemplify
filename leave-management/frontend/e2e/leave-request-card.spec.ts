import { expect, Page, Route, test } from '@playwright/test';

// Legacy records can miss decision dates or names. The card must render them, not crash the list.

const organization = {
  id: 'org-1',
  name: 'Acme Limited',
  role: 'admin',
  appPermissions: { 'leave-management': ['*'] },
};

const user = {
  id: 'employee-1',
  name: 'Ada Okafor',
  email: 'ada@example.com',
  organizations: [organization],
  currentOrganization: organization,
  teams: [],
};

const base = {
  userId: 'employee-1',
  userName: 'Ada Okafor',
  userEmail: 'ada@example.com',
  organizationId: 'org-1',
  organizationName: 'Acme Limited',
  leaveType: 'annual',
  leaveTypeName: 'Annual Leave',
  startDate: '2026-12-14T00:00:00.000Z',
  endDate: '2026-12-15T00:00:00.000Z',
  numberOfDays: 2,
  timezone: 'Europe/London',
  auditLog: [],
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
};

const legacyRequests = [
  // Approved with no approvedAt and an empty approver name.
  { ...base, _id: 'legacy-approved', status: 'approved', approvedBy: { userId: 'm1', userName: '', approvalType: 'line_manager' } },
  // Rejected with an unparseable date.
  { ...base, _id: 'legacy-rejected', status: 'rejected', rejectedBy: { userId: 'm1', userName: 'Grace Bello', rejectedAt: 'not-a-date', rejectionReason: 'Cover needed.' } },
  // Cancelled with no cancelledAt.
  { ...base, _id: 'legacy-cancelled', status: 'cancelled', cancelledBy: { userId: 'employee-1', userName: 'Ada Okafor' } },
  // Pending with no start date.
  { ...base, _id: 'legacy-pending', status: 'pending', startDate: undefined, reason: 'Old record.' },
];

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function mockApi(page: Page) {
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e-token'));
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/me')) return json(route, { user, currentOrganizationId: 'org-1' });
    if (path.endsWith('/leave-requests/approvals')) {
      return json(route, { requests: [legacyRequests[3]], pagination: { page: 1, pages: 1, total: 1, limit: 10 } });
    }
    if (path.endsWith('/leave-requests')) {
      return json(route, { requests: legacyRequests, pagination: { page: 1, pages: 1, total: legacyRequests.length, limit: 10 } });
    }
    if (path.endsWith('/leave-policies')) return json(route, { policy: { leaveTypes: [] } });
    return json(route, {});
  });
}

test('leave list renders legacy requests with missing or invalid decision dates', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await mockApi(page);

  await page.goto('/leave-requests');
  await expect(page.getByRole('article')).toHaveCount(4);

  const approved = page.getByRole('article').nth(0);
  await expect(approved.getByText('Approved', { exact: true }).last()).toBeVisible();
  await expect(approved).not.toContainText('Approved by');
  await expect(approved).not.toContainText(' on ');

  const rejected = page.getByRole('article').nth(1);
  await expect(rejected).toContainText('Rejected by Grace Bello');
  await expect(rejected).not.toContainText('Grace Bello on');
  await expect(rejected).toContainText('Cover needed.');

  const cancelled = page.getByRole('article').nth(2);
  await expect(cancelled).toContainText('Cancelled by Ada Okafor');
  await expect(cancelled).not.toContainText('Ada Okafor on');

  const pending = page.getByRole('article').nth(3);
  await expect(pending).toContainText(/Dec 1[45], 2026/);

  expect(pageErrors.filter((message) => /Invalid time value|RangeError/.test(message))).toEqual([]);
});

test('approvals list renders a legacy pending request without a start date', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await mockApi(page);

  await page.goto('/approvals');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Approve Ada Okafor/ })).toBeVisible();
  expect(pageErrors.filter((message) => /Invalid time value|RangeError/.test(message))).toEqual([]);
});
