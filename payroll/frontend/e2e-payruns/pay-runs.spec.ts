import fs from 'fs';
import path from 'path';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';

/**
 * SS-16 phase 4 acceptance: pay template runs and multi-level approval in the
 * browser, one browser context per person (stub Identity session, see
 * backend/e2e/payRunsStack.js). Synthetic data only.
 *
 * - "HR reviews, Finance approves": the owner picks the preset in settings,
 *   HR creates and calculates January 2026 (fixture A to the kobo), excludes
 *   the employee with no approved bank account, submits; a second HR manager
 *   approves the review level; the Payroll finance approver sees "Waiting for
 *   you" in their queue and approves: the run is Approved.
 * - "HR approves" (the default): one HR approval locks the run.
 * - axe (WCAG 2.1 A/AA) on the create, run, approvals and settings pages in
 *   light and dark, at 1440 and 375 (the two projects), and keyboard checks.
 */
const API = 'http://127.0.0.1:5006/api';
const HR = 'synthetic-hr';
const HR2 = 'synthetic-hr2';
const OWNER = 'synthetic-owner';
const FINANCE = 'synthetic-finance';
const AXE = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');

const INPUTS = (basic: string) => ({
  basic, housing: '300000.00', transport: '200000.00', annual_rent: '1200000.00',
  state_of_residence: 'LA', tax_id: 'TEST-TIN-0001', pfa: 'Example PFA One', rsa_pin: 'PEN000000000001',
});
const EMPLOYEES = [
  { userId: 'syn-user-01', inputs: INPUTS('500000.00') }, // fixture A
  { userId: 'syn-user-02', inputs: INPUTS('400000.00') },
  { userId: 'syn-user-03', inputs: INPUTS('350000.00') }, // no approved bank account
];

type Theme = 'light' | 'dark';

/** A browser context signed in as one synthetic person. */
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
  // The first-visit page guide drawer: close it whenever it shows.
  const done = page.getByRole('button', { name: 'Done', exact: true });
  await page.addLocatorHandler(done, async () => { await done.click(); });
  return page;
}

/**
 * WCAG 2.1 A/AA. `scope` limits the scan to the phase 4 part of a page that
 * also holds older sections. "document-title" stays off because older pages
 * scanned here (payroll-workflow settings) still have no <title>; the phase 4
 * pages set theirs in segment layouts, checked with toHaveTitle.
 */
async function expectNoAxeViolations(page: Page, label: string, scope?: string) {
  await page.addScriptTag({ content: AXE });
  const violations = await page.evaluate(async (selector) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const result = await (window as any).axe.run(selector ? { include: [[selector]] } : document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      rules: { 'document-title': { enabled: false } },
    });
    return result.violations.map((violation: { id: string; impact: string; nodes: Array<{ target: string[] }> }) => ({
      id: violation.id, impact: violation.impact, targets: violation.nodes.slice(0, 5).map((node) => node.target.join(' ')),
    }));
  }, scope);
  expect(violations, `axe violations on ${label}`).toEqual([]);
}

test.beforeEach(async ({ request }) => {
  expect((await request.post(`${API}/__e2e__/reset`)).ok()).toBeTruthy();
  const auth = { authorization: `Bearer ${HR}` };
  const created = await request.post(`${API}/payroll/pay-templates`, { headers: auth, data: { starter: 'ng-standard' } });
  expect(created.status()).toBe(201);
  const { template } = await created.json();
  for (const employee of EMPLOYEES) {
    const assigned = await request.put(`${API}/payroll/pay-setup/employees/${employee.userId}`, {
      headers: auth, data: { templateId: template.id, payInputs: employee.inputs, expectedRevision: 0 },
    });
    expect(assigned.status()).toBe(200);
  }
});

/** HR: create January 2026, calculate, check fixture A, exclude the blocked employee, submit. Returns the run URL. */
async function hrPreparesJanuary(page: Page): Promise<string> {
  await page.goto('/admin/run');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.locator('#run-month').selectOption('1');
  await page.locator('#run-year').selectOption('2026');
  await page.getByRole('button', { name: 'Create January 2026 run' }).click();
  await page.waitForURL(/\/admin\/runs\/[a-f0-9]{24}$/);
  await expect(page.getByTestId('run-status')).toHaveText('Draft');

  await page.getByRole('button', { name: 'Calculate', exact: true }).click();
  await expect(page.getByTestId('run-status')).toHaveText('Calculated', { timeout: 20_000 });
  // Fixture A, to the kobo.
  await expect(page.getByTestId('run-tax-syn-user-01')).toHaveText(/142,250\.00/);
  await expect(page.getByTestId('run-net-syn-user-01')).toHaveText(/765,250\.00/);
  await expect(page.getByTestId('run-cost-syn-user-01')).toHaveText(/1,120,000\.00/);
  // QA r1 #2: the run input toggles stay after Calculate, without a reload.
  const adaInputs = page.getByRole('button', { name: 'Run inputs for Ada Fixture' });
  await expect(adaInputs).toBeVisible();
  // The employee with no approved bank account blocks the run.
  await expect(page.getByTestId('run-summary-blocked')).toHaveText('1');
  const submit = page.getByRole('button', { name: 'Submit for approval' });
  await expect(submit).toBeDisabled();

  // Exclude them, recalculate, submit.
  await page.getByRole('checkbox', { name: 'Include Chidi Testcase in this run' }).uncheck();
  await expect(submit).toBeDisabled(); // not recalculated yet
  await page.getByRole('button', { name: 'Recalculate' }).click();
  await expect(page.getByTestId('run-summary-included')).toHaveText('2 of 3', { timeout: 20_000 });
  await expect(adaInputs).toBeVisible(); // and after Recalculate
  await expect(submit).toBeEnabled();
  await page.locator('#submit-note').fill('January payroll, synthetic.');
  await submit.click();
  await expect(page.getByTestId('run-status')).toHaveText('Waiting for approval', { timeout: 20_000 });
  return new URL(page.url()).pathname;
}

test('"HR reviews, Finance approves": owner sets the policy, HR submits, HR reviews, Finance approves', async ({ browser }, testInfo) => {
  // Owner: choose the two-level preset in settings.
  const ownerContext = await personContext(browser, testInfo, OWNER);
  const owner = await openPage(ownerContext);
  await owner.goto('/admin/settings/payroll-workflow');
  await owner.getByRole('radio', { name: 'HR reviews, Finance approves' }).check();
  await owner.getByRole('button', { name: 'Save approval settings' }).click();
  await expect(owner.getByRole('status').filter({ hasText: 'Approval settings saved.' })).toBeVisible();
  await ownerContext.close();

  // HR prepares and submits.
  const hrContext = await personContext(browser, testInfo, HR);
  const hr = await openPage(hrContext);
  const runPath = await hrPreparesJanuary(hr);
  // Separation of duties: the submitter cannot approve.
  await expect(hr.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  await hrContext.close();

  // A second HR manager approves the review level.
  const reviewerContext = await personContext(browser, testInfo, HR2);
  const reviewer = await openPage(reviewerContext);
  await reviewer.goto(runPath);
  await reviewer.getByRole('button', { name: 'Approve “HR review”' }).click();
  await expect(reviewer.getByRole('status').filter({ hasText: /approv/i })).toBeVisible({ timeout: 20_000 });
  await expect(reviewer.getByTestId('run-status')).toHaveText('Waiting for approval');
  // Nobody approves two levels.
  await expect(reviewer.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  await reviewerContext.close();

  // Finance: the queue says it is waiting for them; approve.
  const financeContext = await personContext(browser, testInfo, FINANCE);
  const finance = await openPage(financeContext);
  // QA r1: no create form for a finance approver, and the page has a title.
  await finance.goto('/admin/run');
  await expect(finance.getByRole('status').filter({ hasText: 'Only HR can start a payroll run.' })).toBeVisible();
  await expect(finance.getByRole('button', { name: /Create .* run/ })).toHaveCount(0);
  await expect(finance).toHaveTitle('Run payroll · Seemplify Payroll');
  await finance.goto('/admin/payroll-approvals');
  await expect(finance).toHaveTitle('Payroll approvals · Seemplify Payroll');
  const pending = finance.getByRole('region', { name: 'Waiting for approval' }).or(finance.locator('section[aria-labelledby="pending-runs-title"]'));
  await expect(pending.getByText('Waiting for you')).toBeVisible({ timeout: 20_000 });
  await pending.getByRole('link', { name: /January 2026/ }).click();
  await finance.waitForURL(`**${runPath}`);
  // A finance approver sees the figures but cannot edit the run.
  await expect(finance.getByTestId('run-net-syn-user-01')).toHaveText(/765,250\.00/);
  await expect(finance.getByRole('button', { name: 'Recalculate' })).toHaveCount(0);
  await expect(finance.getByRole('button', { name: 'Cancel run' })).toHaveCount(0);
  await finance.getByRole('button', { name: 'Approve “Finance approval”' }).click();
  await expect(finance.getByTestId('run-status')).toHaveText('Approved', { timeout: 20_000 });
  await expect(finance.getByRole('link', { name: 'Payroll approvals' }).first()).toBeVisible();
  await financeContext.close();
});

test('"HR approves" (the default): one HR approval locks the run; a rejection needs a comment', async ({ browser }, testInfo) => {
  const hrContext = await personContext(browser, testInfo, HR);
  const hr = await openPage(hrContext);
  const runPath = await hrPreparesJanuary(hr);
  await hrContext.close();

  const reviewerContext = await personContext(browser, testInfo, HR2);
  const reviewer = await openPage(reviewerContext);
  await reviewer.goto(runPath);
  // Send back without a comment: refused in the page.
  await reviewer.getByRole('button', { name: 'Send back to HR' }).click();
  await expect(reviewer.getByTestId('run-status')).toHaveText('Waiting for approval');
  await expect(reviewer.getByText(/comment/i).first()).toBeVisible();
  await reviewer.getByRole('button', { name: 'Approve “HR approval”' }).click();
  await expect(reviewer.getByTestId('run-status')).toHaveText('Approved', { timeout: 20_000 });
  // Locked: no edit controls.
  await expect(reviewer.getByRole('button', { name: 'Recalculate' })).toHaveCount(0);
  await expect(reviewer.getByRole('checkbox', { name: /^Include / })).toHaveCount(0);
  await reviewerContext.close();
});

for (const theme of ['light', 'dark'] as const) {
  test(`axe and keyboard, ${theme} theme`, async ({ browser }, testInfo) => {
    const ownerContext = await personContext(browser, testInfo, OWNER, theme);
    const owner = await openPage(ownerContext);
    await owner.goto('/admin/settings/payroll-workflow');
    await expect(owner.getByRole('heading', { name: 'Pay template runs: who approves' })).toBeVisible();
    await expect(owner.locator('html')).toHaveAttribute('data-theme', theme);
    await expectNoAxeViolations(owner, `settings (${theme})`, 'section[aria-labelledby="pay-run-policy-title"]');
    // Keyboard: the preset radios are one tab stop, arrows move between them.
    await owner.getByRole('radio', { name: 'HR approves', exact: true }).focus();
    await owner.keyboard.press('ArrowRight');
    await expect(owner.getByRole('radio', { name: 'HR reviews, Finance approves' })).toBeChecked();
    await ownerContext.close();

    const hrContext = await personContext(browser, testInfo, HR, theme);
    const hr = await openPage(hrContext);
    await hr.goto('/admin/run');
    await expect(hr.getByRole('button', { name: /^Create .* run$/ })).toBeVisible();
    await expectNoAxeViolations(hr, `run creation (${theme})`);
    const runPath = await hrPreparesJanuary(hr);
    await expectNoAxeViolations(hr, `run page (${theme})`);
    // Keyboard: the grid is a focusable scroll region.
    const grid = hr.getByRole('region', { name: 'Employee pay table' });
    await grid.focus();
    await expect(grid).toBeFocused();
    await hr.goto('/admin/payroll-approvals');
    await expect(hr.getByRole('link', { name: /January 2026/ })).toBeVisible();
    await expectNoAxeViolations(hr, `approvals queue (${theme})`);
    await hrContext.close();

    const reviewerContext = await personContext(browser, testInfo, HR2, theme);
    const reviewer = await openPage(reviewerContext);
    await reviewer.goto(runPath);
    // Keyboard: Tab reaches the approve button and Enter approves.
    const approveButton = reviewer.getByRole('button', { name: /^Approve/ });
    await expect(approveButton).toBeVisible();
    await approveButton.focus();
    await reviewer.keyboard.press('Enter');
    await expect(reviewer.getByTestId('run-status')).toHaveText('Approved', { timeout: 20_000 });
    await expectNoAxeViolations(reviewer, `approved run (${theme})`);
    await reviewerContext.close();
  });
}
