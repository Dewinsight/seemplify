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
const LONG_SPACED_NAME = 'Holiday '.repeat(13).slice(0, 100).trim();
const oneOffChristmas = { id: 'h-xmas-last-year', name: 'Christmas Day', date: `${year - 1}-12-25`, isRecurring: false, needsConfirmation: false };

type HolidayPost = { date: string; name: string; isRecurring?: boolean; replaceOneOffs?: boolean };

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

const defaultHolidays = [
  { id: 'h-long', name: LONG_NAME, date: `${year}-06-12`, isRecurring: false, needsConfirmation: false },
  { id: 'h-long-spaced', name: LONG_SPACED_NAME, date: `${year}-10-01`, isRecurring: false, needsConfirmation: false },
];

async function openPanel(page: Page, posts: HolidayPost[], conflict = oneOffChristmas, holidays: object[] = defaultHolidays) {
  await page.addInitScript(() => localStorage.setItem('accessToken', 'e2e-token'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/auth/me')) return json(route, { user, currentOrganizationId: 'org-1' });
    if (path.endsWith('/leave-policies/holidays') && request.method() === 'GET') {
      return json(route, {
        year,
        holidayCalendar: 'NG',
        holidays,
      });
    }
    if (path.endsWith('/leave-policies/holidays') && request.method() === 'POST') {
      const body = request.postDataJSON() as HolidayPost;
      posts.push(body);
      if (!body.replaceOneOffs) {
        // Vary the response time so the warning arrives at different points
        // in React's render cycle, which is how QA saw it go missing.
        await new Promise((resolve) => setTimeout(resolve, posts.length % 4 * 15));
        return json(route, { error: 'Christmas Day is already a holiday on 25 December for single years', code: 'ONE_OFF_CONFLICT', conflicts: [conflict] }, 409);
      }
      return json(route, { success: true, holiday: { id: 'h-new', ...body }, replaced: [conflict] }, 201);
    }
    return json(route, {});
  });
  const firstList = page.waitForResponse((response) => response.request().method() === 'GET'
    && new URL(response.url()).pathname.endsWith('/leave-policies/holidays'));
  await page.goto('/admin?tab=public-holidays');
  await expect(page.getByRole('heading', { name: 'Public holidays' })).toBeVisible();
  // Wait for the first list load (and a second one from React's dev double
  // effect, if any) so tests that count reloads start from a quiet page.
  await firstList;
  await page.waitForLoadState('networkidle');
}

// Counts list loads that finish from now on.
function countListLoads(page: Page) {
  const counter = { loads: 0 };
  page.on('requestfinished', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname.endsWith('/leave-policies/holidays')) counter.loads += 1;
  });
  return counter;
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
    // 20 dialog round trips take about 25 s on a fast machine.
    test.setTimeout(120_000);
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

  test('Replace can be reached and used from the keyboard straight away', async ({ page }) => {
    const posts: HolidayPost[] = [];
    await openPanel(page, posts);
    const dialog = await fillYearlyChristmas(page);
    await dialog.getByRole('button', { name: 'Add holiday' }).click();
    await expect(dialog.getByRole('group', { name: /already has a holiday for one year only/ })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Replace with yearly holiday' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    expect(posts.filter((post) => post.replaceOneOffs)).toHaveLength(1);
  });

  test('a long holiday name wraps inside the replace warning', async ({ page }) => {
    const longConflict = { ...oneOffChristmas, name: LONG_NAME };
    for (const viewport of [{ width: 1280, height: 800 }, { width: 683, height: 330 }, { width: 320, height: 568 }]) {
      await page.setViewportSize(viewport);
      await openPanel(page, [], longConflict);
      const dialog = await fillYearlyChristmas(page);
      await dialog.getByRole('button', { name: 'Add holiday' }).click();
      const warning = dialog.getByRole('group', { name: /already has a holiday for one year only/ });
      await expect(warning).toBeVisible();
      const overflow = await warning.evaluate((node) => {
        const body = node.parentElement as HTMLElement;
        return { warning: node.scrollWidth - node.clientWidth, body: body.scrollWidth - body.clientWidth };
      });
      expect(overflow, `${viewport.width}x${viewport.height}`).toEqual({ warning: 0, body: 0 });
      await page.keyboard.press('Escape');
      await page.unroute('**/api/**');
    }
  });

  test('delete buttons stay on screen at 320x256 with long names', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 256 });
    await openPanel(page, []);
    const banner = page.getByText('Holiday changes apply to new leave requests. If you add a holiday, pending requests are corrected when approved. For approved requests, give the days back in', { exact: false });
    await expect(banner).toBeVisible();
    await expect(banner.getByRole('link', { name: 'Holiday corrections' })).toBeVisible();
    // The banner must fit the narrow screen: no sideways scroll.
    expect(await banner.evaluate((el) => el.scrollWidth <= el.clientWidth && document.documentElement.scrollWidth <= 320)).toBe(true);
    await expect(page.getByText('including requests already made')).toHaveCount(0);
    for (const name of [LONG_NAME, LONG_SPACED_NAME]) {
      await page.getByRole('button', { name: `Delete ${name}` }).click();
      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toBeVisible();
      // The body must not promise a recount of requests already made.
      await expect(dialog).toHaveAccessibleDescription(/^New leave requests will count .+ as a working day\. Requests already made keep the days they were charged\.$/);
      await expect(dialog.getByRole('button', { name: 'Keep holiday' }), name).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole('button', { name: 'Delete holiday' }), name).toBeInViewport({ ratio: 1 });
      const layout = await dialog.evaluate((panel) => {
        const title = panel.querySelector('h3') as HTMLElement;
        const body = panel.firstElementChild as HTMLElement;
        return { bodyHeight: body.clientHeight, titleOverflow: title.scrollWidth - title.clientWidth, scrolls: getComputedStyle(body).overflowY };
      });
      expect(layout.bodyHeight, name).toBeGreaterThanOrEqual(100);
      expect(layout.titleOverflow, name).toBeLessThanOrEqual(0);
      expect(layout.scrolls).toBe('auto');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    }
  });
});

// axe-core is a pinned devDependency (package.json); it is injected straight
// into the page.
async function axeViolations(page: Page, selector: string) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async (sel) => {
    const result = await (window as unknown as { axe: { run: (context: string) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } })
      .axe.run(sel);
    return result.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).join(', ')}`);
  }, selector);
}

test.describe('QA round 6: scrolling dialog bodies work by keyboard', () => {
  for (const viewport of [{ width: 683, height: 330 }, { width: 320, height: 256 }]) {
    test(`delete dialog with a 100-character name at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openPanel(page, []);
      await page.getByRole('button', { name: `Delete ${LONG_NAME}` }).click();
      const dialog = page.getByRole('alertdialog');
      const keep = dialog.getByRole('button', { name: 'Keep holiday' });
      const remove = dialog.getByRole('button', { name: 'Delete holiday' });
      // Initial focus is unchanged.
      await expect(keep).toBeFocused();

      expect(await axeViolations(page, '[role="alertdialog"]')).toEqual([]);

      if (viewport.height > 256) {
        // QA saw 29 px of scrolling here. The smaller short-screen title now
        // fits, so the body needs no scrolling and adds no tab stop.
        expect(await dialog.evaluate((panel) => {
          const body = panel.firstElementChild as HTMLElement;
          return body.scrollHeight - body.clientHeight;
        })).toBeLessThanOrEqual(1);
        await expect(dialog.getByRole('region')).toHaveCount(0);
        return;
      }

      // The body scrolls here, so it is a named region in the Tab cycle:
      // body, Keep holiday, Delete holiday, then back to the body.
      const region = dialog.getByRole('region', { name: `Delete ${LONG_NAME}?` });
      await expect(region).toHaveAttribute('tabindex', '0');
      await page.keyboard.press('Shift+Tab');
      await expect(region).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(keep).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(remove).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(region).toBeFocused();
      // An outline, not an inset box-shadow: outlines are painted after the
      // content, so the title can't cover the ring's top edge.
      expect(await region.evaluate((node) => {
        const style = getComputedStyle(node);
        return { style: style.outlineStyle, width: style.outlineWidth, offset: style.outlineOffset };
      }), 'focus ring').toEqual({ style: 'solid', width: '2px', offset: '-2px' });

      const scrollTop = () => region.evaluate((node) => node.scrollTop);
      const maxScroll = await region.evaluate((node) => node.scrollHeight - node.clientHeight);
      expect(maxScroll).toBeGreaterThan(0);
      expect(await scrollTop()).toBe(0);
      await page.keyboard.press('ArrowDown');
      await expect.poll(scrollTop).toBeGreaterThan(0);
      await page.keyboard.press('PageDown');
      await page.keyboard.press('PageDown');
      await expect.poll(scrollTop).toBeGreaterThanOrEqual(maxScroll - 1);
      await expect(dialog.getByText('Requests already made keep the days they were charged.')).toBeInViewport({ ratio: 1 });
      await expect(dialog).toBeVisible();

      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });
  }

  test('a failed delete at 683x330 makes the body a focusable region with no axe violations', async ({ page }) => {
    await page.setViewportSize({ width: 683, height: 330 });
    await openPanel(page, []);
    await page.route('**/api/leave-policies/holidays/*', (route) => (route.request().method() === 'DELETE'
      ? json(route, { error: 'Server error' }, 500)
      : route.fallback()));
    await page.getByRole('button', { name: `Delete ${LONG_NAME}` }).click();
    const dialog = page.getByRole('alertdialog');
    // It fits before the error.
    await expect(dialog.getByRole('region')).toHaveCount(0);

    await dialog.getByRole('button', { name: 'Delete holiday' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    // The error box makes the body scroll, so it becomes a named, focusable region.
    const region = dialog.getByRole('region', { name: `Delete ${LONG_NAME}?` });
    await expect(region).toHaveAttribute('tabindex', '0');
    expect(await region.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(1);
    expect(await axeViolations(page, '[role="alertdialog"]')).toEqual([]);
    await expect(dialog.getByRole('button', { name: 'Keep holiday' })).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole('button', { name: 'Delete holiday' })).toBeInViewport({ ratio: 1 });
  });

  test('when the window grows, focus on the scroll region moves to Keep holiday', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 256 });
    await openPanel(page, []);
    await page.getByRole('button', { name: `Delete ${LONG_NAME}` }).click();
    const dialog = page.getByRole('alertdialog');
    const region = dialog.getByRole('region', { name: `Delete ${LONG_NAME}?` });
    await page.keyboard.press('Shift+Tab');
    await expect(region).toBeFocused();

    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(dialog.getByRole('region')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Keep holiday' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog.getByRole('button', { name: 'Delete holiday' })).toBeFocused();
  });

  test('a delete dialog that fits adds no extra tab stop', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openPanel(page, []);
    await page.getByRole('button', { name: `Delete ${LONG_SPACED_NAME}` }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('button', { name: 'Keep holiday' })).toBeFocused();
    await expect(dialog.getByRole('region')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.getByRole('button', { name: 'Delete holiday' })).toBeFocused();
    expect(await axeViolations(page, '[role="alertdialog"]')).toEqual([]);
  });

  for (const viewport of [{ width: 683, height: 330 }, { width: 320, height: 256 }]) {
    test(`add dialog with the replace warning has no axe violations at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openPanel(page, [], { ...oneOffChristmas, name: LONG_NAME });
      const dialog = await fillYearlyChristmas(page);
      await dialog.getByRole('button', { name: 'Add holiday' }).click();
      await expect(dialog.getByRole('group', { name: /already has a holiday for one year only/ })).toBeFocused();
      expect(await axeViolations(page, '[role="dialog"]')).toEqual([]);
    });
  }
});

test.describe('double click on Add holiday', () => {
  for (const viewport of [{ width: 683, height: 330 }, { width: 640, height: 360 }]) {
    test(`never replaces the one-off at ${viewport.width}x${viewport.height} (10 runs)`, async ({ page }) => {
      // Ten runs with pauses come close to the default 30 s on a busy machine.
      test.setTimeout(90_000);
      await page.setViewportSize(viewport);
      const posts: HolidayPost[] = [];
      await openPanel(page, posts);
      const gaps = [80, 120, 160, 200, 250];

      for (let run = 0; run < 10; run += 1) {
        const dialog = await fillYearlyChristmas(page);
        const box = await dialog.getByRole('button', { name: 'Add holiday' }).boundingBox();
        if (!box) throw new Error('Add holiday button has no box');
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        const gap = gaps[run % gaps.length];
        // Even runs: a real double click (second click has detail 2).
        // Odd runs: two separate single clicks, which only the arming delay
        // and the swapped button order can stop.
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForTimeout(gap);
        const clickCount = run % 2 === 0 ? 2 : 1;
        await page.mouse.down({ clickCount });
        await page.mouse.up({ clickCount });

        const warning = dialog.getByRole('group', { name: /already has a holiday for one year only/ });
        await expect(warning, `run ${run + 1}`).toBeVisible();
        const underPointer = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.closest('button')?.textContent?.trim() || null, [x, y]);
        expect(underPointer, `run ${run + 1}: button where Add holiday was`).not.toBe('Replace with yearly holiday');
        await page.waitForTimeout(300);
        expect(posts.filter((post) => post.replaceOneOffs), `run ${run + 1}`).toHaveLength(0);

        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
      }
    });
  }
});

test.describe('review follow-ups', () => {
  test('a change that lost a race says so and reloads the list', async ({ page }) => {
    await openPanel(page, []);
    const list = countListLoads(page);
    await page.route('**/api/leave-policies/holidays', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      return json(route, { error: 'Someone else changed the public holidays while you were saving.', code: 'POLICY_CHANGED' }, 409);
    });

    await page.getByRole('button', { name: 'Add holiday' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add public holiday' });
    await dialog.getByLabel('Name').fill('Democracy Day');
    await dialog.getByLabel('Date').fill(`${year}-06-13`);
    await dialog.getByRole('button', { name: 'Add holiday' }).click();

    await expect(dialog.getByRole('alert')).toHaveText(/Someone else changed the public holidays at the same time, so this wasn’t saved\. We’ve reloaded the list\./);
    await expect(dialog).toBeVisible();
    await expect.poll(() => list.loads).toBeGreaterThan(0);
  });

  test('a preset that lost a race keeps its message after the list reloads', async ({ page }) => {
    await openPanel(page, []);
    const list = countListLoads(page);
    let presetCalls = 0;
    await page.route('**/api/leave-policies/holidays/presets/ng', (route) => {
      presetCalls += 1;
      if (presetCalls === 1) {
        return json(route, { error: 'Someone else changed the public holidays while you were saving.', code: 'POLICY_CHANGED' }, 409);
      }
      return json(route, {
        success: true, year, calendar: 'NG', skipped: [], manualEntryRequired: [], addedThisYearOnly: [],
        added: [{ id: 'h-ny', name: 'New Year’s Day', date: `${year}-01-01`, isRecurring: true, needsConfirmation: false }],
      });
    });

    const preset = page.getByRole('button', { name: `Add Nigeria public holidays for ${year}` });
    await preset.click();

    // The reload starts after the 409. Wait for it to finish, then the message must still be there.
    await expect.poll(() => list.loads).toBeGreaterThan(0);
    await expect(preset).not.toHaveAttribute('aria-disabled', 'true');
    const alert = page.getByRole('alert').filter({ hasText: 'Someone else changed the public holidays' });
    await expect(alert).toHaveText('Someone else changed the public holidays at the same time, so this wasn’t saved. We’ve reloaded the list. Check it, then try again.');
    await page.waitForTimeout(300);
    await expect(alert).toBeVisible();
    // The reloaded list stays on screen with the message.
    await expect(page.getByRole('list').or(page.getByRole('table')).first()).toBeVisible();

    // A later run that works clears the message and shows its summary.
    await preset.click();
    await expect(page.getByText(`Added 1 Nigeria public holiday for ${year}.`)).toBeVisible();
    await expect(alert).toHaveCount(0);
  });

  test('an edit that lost a race closes, shows the message over the reloaded list and keeps nothing stale', async ({ page }) => {
    await openPanel(page, []);
    const list = countListLoads(page);
    const puts: unknown[] = [];
    await page.route('**/api/leave-policies/holidays/*', (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      puts.push(route.request().postDataJSON());
      return json(route, { error: 'Someone else changed the public holidays while you were saving.', code: 'POLICY_CHANGED' }, 409);
    });

    await page.getByRole('button', { name: `Edit ${LONG_SPACED_NAME}` }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill('Renamed by me');
    await dialog.getByRole('button', { name: /^Save/ }).click();

    await expect(dialog).toBeHidden();
    const alert = page.getByRole('alert').filter({ hasText: 'Someone else changed the public holidays' });
    await expect(alert).toHaveText(/so this wasn’t saved. We’ve reloaded the list./);
    await expect.poll(() => list.loads).toBeGreaterThan(0);
    expect(puts).toHaveLength(1);
  });

  test('renaming a yearly holiday from another year sends the date it was saved with', async ({ page }) => {
    const yearly = { id: 'h-new-year', name: 'New Year', date: `${year}-01-01T00:00:00.000Z`, storedDate: `${year - 2}-01-01`, isRecurring: true, needsConfirmation: false };
    await openPanel(page, [], oneOffChristmas, [yearly]);
    const puts: Array<Record<string, unknown>> = [];
    await page.route('**/api/leave-policies/holidays/h-new-year', async (route) => {
      puts.push(route.request().postDataJSON());
      return json(route, { success: true, holiday: { ...yearly, name: 'New Year’s Day', date: `${year - 2}-01-01` }, replaced: [] });
    });

    await page.getByRole('button', { name: 'Edit New Year' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit public holiday' });
    await expect(dialog.getByLabel('Date')).toHaveValue(`${year}-01-01`);
    await dialog.getByLabel('Name').fill('New Year’s Day');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();

    expect(puts).toEqual([{ name: 'New Year’s Day', date: `${year - 2}-01-01`, isRecurring: true }]);
  });

  test('at 320x256 the delete text can be scrolled from the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 256 });
    await openPanel(page, []);
    await page.getByRole('button', { name: `Delete ${LONG_NAME}` }).click();
    const dialog = page.getByRole('alertdialog');
    const body = dialog.getByRole('region', { name: `Delete ${LONG_NAME}?` });
    await expect(dialog.getByRole('button', { name: 'Keep holiday' })).toBeFocused();

    // Shift+Tab from the first button reaches the scrolling body.
    await page.keyboard.press('Shift+Tab');
    await expect(body).toBeFocused();
    const lastSentence = dialog.getByText('Requests already made keep the days they were charged.');
    await expect(lastSentence).not.toBeInViewport({ ratio: 1 });
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
    await page.keyboard.press('End');
    await expect(lastSentence).toBeInViewport({ ratio: 1 });
  });
});
