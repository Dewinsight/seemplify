import fs from 'fs';
import path from 'path';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';

/**
 * SS-16 phase 6 acceptance: the owner moves a legacy organisation to Pay
 * templates in the browser, against the real engine API (backend/e2e/
 * payRunsStack.js, POST /__e2e__/reset-legacy). Synthetic data only.
 *
 * - dry run -> apply -> reconcile (to the kobo) -> switch, in light and dark,
 *   at 1440 and 375 (the two projects): no sideways scroll, no axe violations;
 *   after the switch the legacy cycles screen says new runs start elsewhere;
 * - an unfinished legacy run blocks the switch, and the page says why;
 * - a raise after the last legacy run is a difference: listed, the switch
 *   stays off; undo works;
 * - with no legacy history the owner must tick a confirmation to switch;
 * - a partial or unreadable answer never crashes the page (review S5);
 * - HR sees the page read-only (counts, no per-employee pay), Finance cannot
 *   open it.
 *
 * The legacy history is made through the real legacy routes (calculate,
 * submit, approve, finalize), never inserted by hand.
 */
const API = 'http://127.0.0.1:5006/api';
const OWNER = 'synthetic-owner';
const HR = 'synthetic-hr';
const FINANCE = 'synthetic-finance';
const AXE = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
type Theme = 'light' | 'dark';

async function personContext(browser: Browser, testInfo: TestInfo, token: string, theme: Theme = 'dark'): Promise<BrowserContext> {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL } = testInfo.project.use;
  const context = await browser.newContext({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, baseURL, colorScheme: theme });
  await context.addInitScript(({ token: value, theme: preference }) => {
    localStorage.setItem('accessToken', value);
    localStorage.setItem('payroll:viewMode', 'admin');
    localStorage.setItem('seemplify_theme', preference);
  }, { token, theme });
  return context;
}

async function openPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  const done = page.getByRole('button', { name: 'Done', exact: true });
  await page.addLocatorHandler(done, async () => { await done.click(); });
  return page;
}

async function expectNoAxeViolations(page: Page, label: string) {
  await page.addScriptTag({ content: AXE });
  const violations = await page.evaluate(async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    // The whole document, navigation included (QA ph6 N2), not just <main>.
    const result = await (window as any).axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    });
    return result.violations.map((violation: { id: string; nodes: Array<{ target: string[] }> }) => ({
      id: violation.id, targets: violation.nodes.slice(0, 5).map((node) => node.target.join(' ')),
    }));
  });
  expect(violations, `axe violations on ${label}`).toEqual([]);
}

/** WCAG 1.4.10 reflow: never wider than the project's viewport (375 on the phone). */
async function expectNoSidewaysScroll(page: Page, label: string) {
  const width = page.viewportSize()?.width ?? 0;
  const { scrollWidth, wide } = await page.evaluate((limit) => ({
    scrollWidth: document.documentElement.scrollWidth,
    wide: Array.from(document.querySelectorAll('body *'))
      .filter((el) => el.getBoundingClientRect().right > limit + 1 && !Array.from(el.children).some((child) => child.getBoundingClientRect().right > limit + 1))
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent || '').trim().slice(0, 40)}"`),
  }), width);
  expect(scrollWidth, `${label}: page is ${scrollWidth}px wide at a ${width}px viewport: ${wide.join('; ')}`).toBeLessThanOrEqual(width);
}

async function check(page: Page, testInfo: TestInfo, theme: Theme, step: string) {
  await expectNoSidewaysScroll(page, `${theme} ${step}`);
  await expectNoAxeViolations(page, `${theme} ${step}`);
  const dir = process.env.E2E_SCREENSHOT_DIR;
  if (dir) await page.screenshot({ path: path.join(dir, `${testInfo.project.name}-${theme}-migration-${step}.png`), fullPage: true });
}

const resetLegacy = async (request: import('@playwright/test').APIRequestContext, body: Record<string, boolean> = {}) => {
  expect((await request.post(`${API}/__e2e__/reset-legacy`, { data: body })).ok()).toBeTruthy();
};

const step = (page: Page, name: string) => page.getByRole('list', { name: 'Migration steps' }).getByRole('button', { name, exact: true });

for (const theme of ['light', 'dark'] as const) {
  test(`owner moves payroll to Pay templates: dry run, apply, reconcile, switch (${theme})`, async ({ browser, request }, testInfo) => {
    await resetLegacy(request);
    const context = await personContext(browser, testInfo, OWNER, theme);
    const page = await openPage(context);
    await page.goto('/admin/settings/payroll-engine');
    await expect(page).toHaveTitle('Move to Pay templates · Seemplify Payroll');
    await expect(page.getByRole('heading', { level: 1, name: 'Move to Pay templates' })).toBeVisible();
    await expect(page.getByTestId('engine-badge')).toHaveText('Legacy');
    await expect(step(page, 'Apply')).toBeDisabled();
    await expect(step(page, 'Switch…')).toBeDisabled();
    // A disabled primary step does not keep the amber "go" look (QA ph6 N3).
    expect(await step(page, 'Switch…').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgb(245, 158, 11)');
    await check(page, testInfo, theme, '1-start');

    await step(page, 'Run dry run').click();
    await expect(page.getByRole('status').filter({ hasText: 'Dry run finished: 3 employees would move to 1 template' })).toBeVisible();
    const report = page.getByRole('region', { name: /Dry-run report/ }).or(page.locator('section[aria-labelledby="dry-run-report"]'));
    await expect(report.getByText('Employees to move')).toBeVisible();
    await expect(page.getByText('Reconciles.')).toBeVisible();
    await check(page, testInfo, theme, '2-dry-run');

    await step(page, 'Apply').click();
    await expect(page.getByRole('status').filter({ hasText: 'Templates ready and 3 employees moved. Reconcile next.' })).toBeVisible();

    await step(page, 'Reconcile').click();
    await expect(page.getByRole('status').filter({ hasText: 'Reconciled: all 3 employees match the last legacy run to the kobo.' })).toBeVisible();
    await expect(page.getByTestId('reconciliation-summary')).toContainText('Against the last locked legacy run (Feb 2026): 3 of 3 employees checked; 3 match');
    await check(page, testInfo, theme, '3-reconciled');

    await step(page, 'Switch…').click();
    const dialog = page.getByRole('dialog', { name: 'Switch payroll to Pay templates?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('This cannot be undone.');
    await expect(dialog).toContainText('checked 3 of 3 employees, and 3 match to the kobo');
    await expect(dialog.getByTestId('confirm-unreconciled')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Switch payroll' }).click();
    await expect(page.getByTestId('engine-badge')).toHaveText('Pay templates');
    await expect(page.getByRole('heading', { name: 'Payroll runs on Pay templates' })).toBeVisible();
    await expect(page.getByText('Switched to Pay templates', { exact: false }).first()).toBeVisible();
    await check(page, testInfo, theme, '4-switched');

    // The legacy screens say where new runs are made now.
    await page.goto('/admin/cycles');
    await expect(page.getByTestId('legacy-engine-notice')).toContainText('runs payroll on Pay templates');
    await expect(page.getByRole('link', { name: 'New cycle' })).toHaveCount(0);
    await expectNoSidewaysScroll(page, `${theme} legacy cycles after switch`);
    await expectNoAxeViolations(page, `${theme} legacy cycles after switch`);
    await page.goto('/admin/run/legacy');
    await expect(page.getByTestId('legacy-engine-notice')).toBeVisible();
    await expect(page.getByRole('button', { name: /^Create cycle/ })).toBeDisabled();
    await expectNoSidewaysScroll(page, `${theme} legacy run after switch`);
    await expectNoAxeViolations(page, `${theme} legacy run after switch`);
    await context.close();
  });
}

test('an unfinished legacy run blocks the switch, and the page says why', async ({ browser, request }, testInfo) => {
  await resetLegacy(request, { inFlight: true });
  const page = await openPage(await personContext(browser, testInfo, OWNER));
  await page.goto('/admin/settings/payroll-engine');
  await step(page, 'Run dry run').click();
  await expect(page.getByText('Unfinished legacy payroll (1)').first()).toBeVisible();
  await expect(page.getByText(/^Run .+: Mar 2026, calculated$/).first()).toBeVisible();
  await step(page, 'Apply').click();
  await expect(page.getByRole('status').filter({ hasText: 'Templates ready' })).toBeVisible();
  await step(page, 'Reconcile').click();
  await expect(page.getByRole('status').filter({ hasText: 'Reconciled: all 3' })).toBeVisible();
  await expect(step(page, 'Switch…')).toBeDisabled();
  await expect(page.getByRole('list', { name: 'What blocks the switch' })).toContainText('1 legacy payroll run is not finished. Finalize or retract it first.');
  await expect(page.getByTestId('engine-badge')).toHaveText('Legacy');
  await expectNoSidewaysScroll(page, 'in-flight blockers');
});

test('a raise after the last legacy run is listed, the switch stays off, and the migration can be undone', async ({ browser, request }, testInfo) => {
  await resetLegacy(request, { mismatch: true });
  const page = await openPage(await personContext(browser, testInfo, OWNER, 'light'));
  await page.goto('/admin/settings/payroll-engine');
  await step(page, 'Run dry run').click();
  await expect(page.getByRole('status').filter({ hasText: 'Dry run finished. Nothing was saved.' })).toBeVisible();
  await step(page, 'Apply').click();
  await expect(page.getByRole('status').filter({ hasText: 'Templates ready' })).toBeVisible();
  await step(page, 'Reconcile').click();
  await expect(page.getByRole('status').filter({ hasText: '1 of 3 employees checked do not match' })).toBeVisible();
  const differences = page.getByRole('region', { name: 'Differences from the legacy run' }).first();
  await expect(differences).toContainText('Ada Fixture');
  // February's real legacy payslip: net 775,500.00, PAYE 144,500.00; the raise changes both.
  await expect(differences).toContainText('775,500.00');
  await expect(differences).toContainText('144,500.00');
  await expect(page.getByText('Does not reconcile: the organisation cannot switch yet.').first()).toBeVisible();
  await expect(step(page, 'Switch…')).toBeDisabled();
  await expectNoSidewaysScroll(page, 'mismatch');
  await expectNoAxeViolations(page, 'mismatch');

  await page.getByRole('button', { name: 'Undo migration…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Undo the migration?' });
  await dialog.getByRole('button', { name: 'Undo migration' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Migration undone: 3 employees' })).toBeVisible();
  await expect(page.getByText('Migration status: Undone (attempt 2).')).toBeVisible();
  await expect(page.getByTestId('engine-badge')).toHaveText('Legacy');
});

test('with no legacy history the owner confirms the switch', async ({ browser, request }, testInfo) => {
  await resetLegacy(request, { noHistory: true });
  const page = await openPage(await personContext(browser, testInfo, OWNER));
  await page.goto('/admin/settings/payroll-engine');
  await step(page, 'Run dry run').click();
  await step(page, 'Apply').click();
  await expect(page.getByRole('status').filter({ hasText: 'Templates ready' })).toBeVisible();
  await step(page, 'Reconcile').click();
  await expect(page.getByRole('status').filter({ hasText: 'There is no locked legacy run to check against.' })).toBeVisible();
  await expect(page.getByTestId('reconciliation-summary')).toContainText('nothing could be checked');
  await step(page, 'Switch…').click();
  const dialog = page.getByRole('dialog', { name: 'Switch payroll to Pay templates?' });
  const confirmSwitch = dialog.getByRole('button', { name: 'Switch payroll' });
  await expect(confirmSwitch).toBeDisabled();
  await expectNoAxeViolations(page, 'confirm unreconciled');
  await dialog.getByTestId('confirm-unreconciled').check();
  await confirmSwitch.click();
  await expect(page.getByTestId('engine-badge')).toHaveText('Pay templates');
});

// By path: the built page may call the API as localhost or 127.0.0.1.
const STATUS_URL = /\/api\/payroll\/engine(\?.*)?$/;
const DRY_RUN_URL = /\/api\/payroll\/engine\/migration\/dry-run$/;

/** A faked API answer, cross-origin like the real one (the page is on 5007, the API on 5006). */
function fakeAnswer(json: unknown) {
  return (route: import('@playwright/test').Route) => {
    const origin = route.request().headers().origin || 'http://127.0.0.1:5007';
    const headers = {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true', Vary: 'Origin',
      'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    return route.fulfill({ json, headers });
  };
}

test('a partial or unreadable answer does not crash the page', async ({ browser, request }, testInfo) => {
  await resetLegacy(request);
  const context = await personContext(browser, testInfo, OWNER);
  // Only the engine: every list and count missing.
  await context.route(STATUS_URL, fakeAnswer({ engine: 'legacy', actor: { canManage: true } }));
  const page = await openPage(context);
  await page.goto('/admin/settings/payroll-engine');
  await expect(page.getByTestId('engine-badge')).toHaveText('Legacy');
  await expect(page.getByText('Migration status: Not started.')).toBeVisible();
  // A dry-run answer without its report.
  await context.route(DRY_RUN_URL, fakeAnswer({ ok: true }));
  await step(page, 'Run dry run').click();
  await expect(page.getByRole('alert').filter({ hasText: 'The server sent an answer this page cannot read.' })).toBeVisible();
  // A status that is not one at all.
  await context.unroute(STATUS_URL);
  await context.route(STATUS_URL, fakeAnswer({ reconciliation: null }));
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: 'The server sent an answer this page cannot read.' })).toBeVisible();
  await context.close();
});

test('HR follows progress read-only; Finance cannot open the page', async ({ browser, request }, testInfo) => {
  await resetLegacy(request);
  // The owner reconciles; HR then sees the counts but no per-employee pay.
  const owner = await openPage(await personContext(browser, testInfo, OWNER));
  await owner.goto('/admin/settings/payroll-engine');
  await step(owner, 'Run dry run').click();
  await step(owner, 'Apply').click();
  await expect(owner.getByRole('status').filter({ hasText: 'Templates ready' })).toBeVisible();
  await step(owner, 'Reconcile').click();
  await expect(owner.getByRole('status').filter({ hasText: 'Reconciled' })).toBeVisible();

  const hr = await openPage(await personContext(browser, testInfo, HR));
  await hr.goto('/admin/settings/payroll-engine');
  await expect(hr.getByRole('note').filter({ hasText: 'Only the organisation owner can run these steps.' })).toBeVisible();
  // The migration is applied, so the first step offers to run again; HR cannot.
  await expect(step(hr, 'Run again')).toBeDisabled();
  await expect(hr.getByTestId('reconciliation-summary')).toContainText('3 of 3 employees checked');
  await expect(hr.getByText('Per-employee amounts are shown to the organisation owner only.')).toBeVisible();

  const finance = await openPage(await personContext(browser, testInfo, FINANCE));
  await finance.goto('/admin/settings/payroll-engine');
  await expect(finance.getByRole('alert').filter({ hasText: 'Only HR administrators can open this page' })).toBeVisible();
});
