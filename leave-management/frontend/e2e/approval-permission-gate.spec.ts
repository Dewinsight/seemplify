import { expect, Page, Route, test } from '@playwright/test';

// The Approvals UI follows Seemplify Identity's Leave permission matrix:
// approve_leaves / approve_all_leaves. Without it there is no Approvals nav
// item, dashboard tile, "Awaiting review" stat or link, and the approvals API
// is never called. The API enforces the same rule; this only checks the UI.

function organization(leavePermissions: string[] | null) {
  return {
    id: 'org-1',
    name: 'Acme Limited',
    role: 'staff',
    permissions: ['members.view'],
    authorization: {
      permissionsByApp: {
        identity: ['members.view'],
        // null: Identity excluded Leave for this member (no leave-management key).
        ...(leavePermissions ? { 'leave-management': leavePermissions } : {}),
      },
    },
  };
}

function userWith(org: ReturnType<typeof organization>) {
  return {
    id: 'user-1',
    name: 'Ada Staff',
    email: 'ada@example.com',
    organizations: [org],
    currentOrganization: org,
    teams: [],
  };
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function mockApi(page: Page, user: ReturnType<typeof userWith>) {
  const approvalsCalls: string[] = [];
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e-token'));
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/auth/me')) return json(route, { user, currentOrganizationId: 'org-1' });
    if (path.endsWith('/leave-requests/approvals')) {
      approvalsCalls.push(path);
      return json(route, { requests: [], pagination: { page: 1, limit: 5, total: 0, pages: 1 } });
    }
    if (path.endsWith('/leave-balances/me/history')) return json(route, { adjustments: [] });
    if (path.endsWith('/leave-balances/summary')) return json(route, { summary: null });
    if (path.endsWith('/leave-balances/me')) return json(route, { balance: null });
    if (path.endsWith('/leave-requests')) {
      return json(route, { requests: [], pagination: { page: 1, limit: 5, total: 0, pages: 0 } });
    }
    return json(route, {});
  });
  return approvalsCalls;
}

const approvalLinks = (page: Page) => page.locator('a[href="/approvals"]');

for (const [label, leavePermissions] of [
  ['staff without approve permissions', ['request_leaves', 'view_own_leaves']],
  ['a member Identity excluded from Leave', null],
] as const) {
  test(`${label}: no Approvals nav, tile or stat, and no approvals API call`, async ({ page }) => {
    const approvalsCalls = await mockApi(page, userWith(organization(leavePermissions as string[] | null)));

    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Leave workspace' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'My calendar' })).toBeVisible();
    await expect(approvalLinks(page)).toHaveCount(0);
    await expect(page.getByText('Awaiting review')).toHaveCount(0);

    await page.goto('/approvals');
    await expect(page.getByTestId('approvals-no-access')).toBeVisible();
    await expect(page.getByTestId('approvals-no-access')).toHaveAttribute('role', 'status');
    await expect(page.getByRole('button', { name: /approve/i })).toHaveCount(0);

    expect(approvalsCalls).toEqual([]);
  });
}

test('a line manager with approve_leaves sees the Approvals nav, tile and stat', async ({ page }) => {
  const approvalsCalls = await mockApi(page, userWith(organization(['request_leaves', 'approve_leaves'])));

  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Leave workspace' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Approvals' })).toBeVisible();
  await expect(page.getByText('Awaiting review')).toBeVisible();
  expect(await approvalLinks(page).count()).toBeGreaterThanOrEqual(2); // nav item + tile
  await expect.poll(() => approvalsCalls.length).toBeGreaterThan(0);
});
