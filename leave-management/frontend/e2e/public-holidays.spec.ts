import { expect, Page, Route, test } from '@playwright/test';

// Synthetic fixtures only. The API is mocked, so these tests exercise the
// Public holidays panel's dialogs in a real browser without a backend.
const organization = {
  id: 'org-1',
  name: 'Acme Limited',
  role: 'admin',
  appPermissions: { 'leave-management': ['*'] },
};
const user = {
  id: 'admin-1',
  sub: 'admin-1',
  name: 'Test Admin',
  email: 'admin@example.com',
  organizations: [organization],
  currentOrganization: organization,
  teams: [],
};

const year = new Date().getUTCFullYear();
const LONG_NAME = 'X'.repeat(100);
const oneOffChristmas = { id: 'h-xmas-last-year', name: 'Christmas Day', date: `${year - 1}-12-25`, isRecurring: false, needsConfirmation: false };

type HolidayPost = { date: string; name: string; isRecurring?: boolean; replaceOneOffs?: boolean };

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function openPanel(page: Page, posts: HolidayPost[]) {
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e-token'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/auth/me')) return json(route, { user, currentOrganizationId: 'org-1' });
    if (path.endsWith('/leave-policies/holidays') && request.method() === 'GET') {
      return json(route, {
        year,
        holidayCalendar: 'NG',
        holidays: [{ id: 'h-long', name: LONG_NAME, date: `${year}-06-12`, isRecurring: false, needsConfirmation: false }],
      });
    }
    if (path.endsWith('/leave-policies/holidays') && request.method() === 'POST') {
      const body = request.postDataJSON() as HolidayPost;
      posts.push(body);
      if (!body.replaceOneOffs) {
        // Vary the response time so the warning arrives at different points
        // in React's render cycle, which is how QA saw it go missing.
        await new Promise((resolve) => setTimeout(resolve, posts.length % 4 * 15));
        return json(route, { error: 'Christmas Day is already a holiday on 25 December for single years', code: 'ONE_OFF_CONFLICT', conflicts: [oneOffChristmas] }, 409);
      }
      return json(route, { success: true, holiday: { id: 'h-new', ...body }, replaced: [oneOffChristmas] }, 201);
    }
    return json(route, {});
  });
  await page.goto('/admin?tab=public-holidays');
  await expect(page.getByRole('heading', { name: 'Public holidays' })).toBeVisible();
}

async function fillYearlyChristmas(page: Page) {
  await page.getByRole('button', { name: 'Add holiday' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add public holiday' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Name').fill('Christmas Day');
  await dialog.getByLabel('Date').fill(`${year}-12-25`);
  await dialog.getByLabel('Repeat every year').check();
  return dialog;
}

async function expectFocusInside(page: Page, selector: string) {
  expect(await page.evaluate((sel) => Boolean(document.querySelector(sel)?.contains(document.activeElement)), selector)).toBe(true);
}

test.describe('public holiday dialogs', () => {
  test.use({ viewport: { width: 683, height: 330 } });

  test('shows and focuses the replace warning on every submit (20 runs, 200% zoom size)', async ({ page }) => {
    const posts: HolidayPost[] = [];
    await openPanel(page, posts);
    const submitWays = ['click', 'enter-on-button', 'enter-in-name'] as const;

    for (let run = 0; run < 20; run += 1) {
      const dialog = await fillYearlyChristmas(page);
      const way = submitWays[run % submitWays.length];
      if (way === 'click') await dialog.getByRole('button', { name: 'Add holiday' }).click();
      if (way === 'enter-on-button') { await dialog.getByRole('button', { name: 'Add holiday' }).focus(); await page.keyboard.press('Enter'); }
      if (way === 'enter-in-name') { await dialog.getByLabel('Name').focus(); await page.keyboard.press('Enter'); }

      const warning = dialog.getByRole('group', { name: /already has a holiday for one year only/ });
      await expect(warning, `run ${run + 1} (${way})`).toBeFocused();
      await expect(warning, `run ${run + 1} (${way})`).toBeInViewport();
      await expect(dialog.getByRole('button', { name: 'Replace with yearly holiday' })).toBeInViewport();
      await expect(dialog.getByRole('button', { name: 'Go back' })).toBeInViewport();
      await expect(dialog.locator('[aria-live="assertive"]')).toContainText('Not saved yet');

      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
    expect(posts.filter((post) => post.replaceOneOffs)).toHaveLength(0);
  });

  test('Enter in a field never replaces; only the Replace button does', async ({ page }) => {
    const posts: HolidayPost[] = [];
    await openPanel(page, posts);
    const dialog = await fillYearlyChristmas(page);
    await dialog.getByRole('button', { name: 'Add holiday' }).click();
    const warning = dialog.getByRole('group', { name: /already has a holiday for one year only/ });
    await expect(warning).toBeFocused();

    const postsBefore = posts.length;
    for (const field of ['Name', 'Date']) {
      for (let press = 0; press < 3; press += 1) {
        await dialog.getByLabel(field).focus();
        await page.keyboard.press('Enter');
      }
      await expect(warning).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Replace with yearly holiday' })).toBeVisible();
    }
    // Give any request a stray Enter could have sent time to arrive.
    await page.waitForTimeout(300);
    expect(posts).toHaveLength(postsBefore);
    expect(posts.filter((post) => post.replaceOneOffs)).toHaveLength(0);

    // Tab never leaves the modal, even after the warning took focus.
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      await expectFocusInside(page, '[role="dialog"]');
    }

    await dialog.getByRole('button', { name: 'Replace with yearly holiday' }).click();
    await expect(dialog).toBeHidden();
    expect(posts.filter((post) => post.replaceOneOffs)).toHaveLength(1);
  });

  test('changing the date or the repeat setting clears the warning', async ({ page }) => {
    const posts: HolidayPost[] = [];
    await openPanel(page, posts);
    const dialog = await fillYearlyChristmas(page);
    await dialog.getByRole('button', { name: 'Add holiday' }).click();
    const warning = dialog.getByRole('group', { name: /already has a holiday for one year only/ });
    await expect(warning).toBeVisible();

    await dialog.getByLabel('Repeat every year').uncheck();
    await expect(warning).toBeHidden();
    await expect(dialog.getByRole('button', { name: 'Add holiday' })).toBeVisible();

    await dialog.getByLabel('Repeat every year').check();
    await dialog.getByRole('button', { name: 'Add holiday' }).click();
    await expect(warning).toBeVisible();
    await dialog.getByLabel('Date').fill(`${year}-12-24`);
    await expect(warning).toBeHidden();
  });

  test('a 100-character name without spaces wraps in the delete dialog', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await openPanel(page, []);
    await page.getByRole('button', { name: `Delete ${LONG_NAME}` }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    const overflow = await dialog.evaluate((panel) => {
      const title = panel.querySelector('h3') as HTMLElement;
      return { title: title.scrollWidth - title.clientWidth, panelRight: panel.getBoundingClientRect().right, viewport: window.innerWidth };
    });
    expect(overflow.title).toBeLessThanOrEqual(0);
    expect(overflow.panelRight).toBeLessThanOrEqual(overflow.viewport);
  });
});
