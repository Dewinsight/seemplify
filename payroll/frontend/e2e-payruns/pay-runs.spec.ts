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
  // No figures yet: say who will be paid, not "0 of 0".
  await expect(page.getByTestId('run-empty')).toHaveText('3 employees are assigned. Select Calculate to see their pay.');
  await expect(page.getByTestId('run-summary-included')).toHaveCount(0);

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

/**
 * Screenshots for the QA rerun: written only when E2E_SCREENSHOT_DIR is set
 * (outside the repository), one per project, theme and step.
 */
/**
 * WCAG 1.4.10 reflow (QA-B2): the page must not be wider than the viewport
 * the project set (375 on the phone). Not window.innerWidth: a mobile browser
 * widens its layout viewport to fit a too-wide page, so innerWidth grows with
 * the overflow and the check could never fail.
 */
async function expectNoSidewaysScroll(page: Page) {
  const width = page.viewportSize()?.width ?? 0;
  const { scrollWidth, wide } = await page.evaluate((limit) => ({
    scrollWidth: document.documentElement.scrollWidth,
    // The leaf elements past the edge, so a failure says what to fix.
    wide: Array.from(document.querySelectorAll('body *'))
      .filter((el) => el.getBoundingClientRect().right > limit + 1 && !Array.from(el.children).some((child) => child.getBoundingClientRect().right > limit + 1))
      .slice(0, 5)
      .map((el) => `${el.tagName.toLowerCase()} "${(el.textContent || '').trim().slice(0, 40)}"`),
  }), width);
  expect(scrollWidth, `page is ${scrollWidth}px wide at a ${width}px viewport: ${wide.join('; ')}`).toBeLessThanOrEqual(width);
}

async function shot(page: Page, testInfo: TestInfo, theme: string, name: string) {
  const dir = process.env.E2E_SCREENSHOT_DIR;
  if (!dir) return;
  await page.screenshot({ path: path.join(dir, `${testInfo.project.name}-${theme}-${name}.png`), fullPage: true });
}

/** The download a click starts, read whole. */
async function downloadOf(page: Page, click: () => Promise<unknown>) {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  const file = await download.path();
  return { name: download.suggestedFilename(), bytes: fs.readFileSync(file!) };
}

/**
 * SS-16 phase 5 acceptance (spec 7.2-7.5, 9, 10 items 5-6), in both themes at
 * 1440 and 375: after approval HR downloads the bank file (CSV checked byte
 * for byte, XLSX downloaded), sees the unverified Kuda warning, downloads the
 * remittance schedules, register and payslip PDFs, sees each export logged,
 * and marks the run paid; the paid run is read-only. The Payroll finance
 * approver then opens the Payments report and downloads it. axe on every new
 * section and keyboard checks.
 */
for (const theme of ['light', 'dark'] as const) {
  test(`phase 5 outputs: bank file, schedules, mark paid, reports (${theme})`, async ({ browser }, testInfo) => {
    const hrContext = await personContext(browser, testInfo, HR, theme);
    const hr = await openPage(hrContext);
    const runPath = await hrPreparesJanuary(hr);
    // Nothing to download before approval.
    await expect(hr.getByTestId('run-outputs')).toHaveCount(0);

    const reviewerContext = await personContext(browser, testInfo, HR2, theme);
    const reviewer = await openPage(reviewerContext);
    await reviewer.goto(runPath);
    await reviewer.getByRole('button', { name: 'Approve “HR approval”' }).click();
    await expect(reviewer.getByTestId('run-status')).toHaveText('Approved', { timeout: 20_000 });
    await reviewerContext.close();

    await hr.goto(runPath);
    const outputs = hr.getByTestId('run-outputs');
    await expect(outputs.getByRole('heading', { name: 'Pay and files' })).toBeVisible({ timeout: 20_000 });
    await expect(outputs.getByText('Seemplify calculates payroll and prepares bank and remittance files. Payments are made from your bank.')).toBeVisible();
    await expect(hr.getByTestId('bank-file-rows')).toHaveText('2');
    await expect(hr.getByTestId('bank-file-total')).toHaveText(/1,457,110\.00/);
    await expect(hr.getByTestId('remittance-reconciliation')).toHaveText(/match the run totals exactly/);
    await expectNoAxeViolations(hr, `run outputs (${theme})`, '[data-testid="run-outputs"]');

    // On a free trial the payments show, but the file does not. The refusal itself is tested in the backend.
    await hr.route('**/outputs', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: { ...body, bankFile: { ...body.bankFile, previewOnly: true } } });
    });
    await hr.reload();
    await expect(hr.getByText('Bank files can be downloaded on a paid plan.')).toBeVisible({ timeout: 20_000 });
    await expect(hr.getByTestId('bank-file-rows')).toHaveText('2');
    await expect(hr.getByRole('button', { name: 'Download bank file' })).toHaveCount(0);
    await expectNoAxeViolations(hr, `run outputs, preview only (${theme})`, '[data-testid="run-outputs"]');
    await hr.unroute('**/outputs');
    await hr.reload();

    // The bank file, CSV: the exact bytes.
    const csv = await downloadOf(hr, () => hr.getByRole('button', { name: 'Download bank file' }).click());
    expect(csv.name).toMatch(/\.csv$/);
    expect(csv.bytes.toString('utf8')).toBe([
      'S/N,Beneficiary Name,Account Number,Bank Code,Bank Name,Amount,Narration',
      '1,Synthetic Account,0000000001,044,Access Bank,765250.00,Salary Jan 2026',
      '2,Synthetic Account,0000000002,044,Access Bank,691860.00,Salary Jan 2026',
      '',
    ].join('\r\n'));
    await expect(hr.getByTestId('run-status')).toHaveText('Exported', { timeout: 20_000 });
    await expect(hr.getByTestId('export-log').locator('tbody tr')).toHaveCount(1);

    // Keyboard: the file type is one radio group; arrows move it to XLSX.
    await hr.getByRole('radio', { name: 'CSV' }).first().focus();
    await hr.keyboard.press('ArrowRight');
    await expect(hr.getByRole('radio', { name: 'XLSX' }).first()).toBeChecked();
    // Review B1: the Kuda layout is shown pending verification and cannot be chosen.
    await expect(hr.getByRole('radio', { name: /Kuda Business/ })).toBeDisabled();
    await expect(hr.getByText('Pending verification', { exact: true })).toBeVisible();
    await expect(hr.getByTestId('bank-format-unverified')).toBeVisible();
    await expect(hr.getByRole('radio', { name: /Standard/ })).toBeChecked();
    // Review S2: a second file names the first and asks before it is made.
    await expect(hr.getByTestId('bank-file-previous')).toContainText(/-B01/);
    await hr.getByRole('button', { name: 'Make another bank file' }).click();
    const again = hr.getByRole('dialog');
    await expect(again).toContainText(/-B01/);
    await expect(again).toContainText('pays everyone twice');
    await expectNoAxeViolations(hr, `re-export dialog (${theme})`, 'dialog');
    await shot(hr, testInfo, theme, 'reexport-dialog');
    const xlsx = await downloadOf(hr, () => again.getByRole('button', { name: 'Make another file' }).click());
    expect(xlsx.name).toMatch(/\.xlsx$/);
    expect(xlsx.bytes.subarray(0, 2).toString('latin1')).toBe('PK');
    await expect(hr.getByTestId('export-log').locator('tbody tr')).toHaveCount(2, { timeout: 20_000 });

    // Remittance (all payees, ZIP of CSVs), register and payslip PDFs.
    const remittance = await downloadOf(hr, () => hr.getByRole('button', { name: /All schedules/ }).click());
    expect(remittance.name).toMatch(/\.zip$/);
    const register = await downloadOf(hr, () => hr.getByRole('button', { name: 'Payroll register CSV' }).click());
    expect(register.bytes.toString('utf8')).toContain('Ada Fixture');
    const payslips = await downloadOf(hr, () => hr.getByRole('button', { name: 'Payslip PDFs (ZIP)' }).click());
    expect(payslips.bytes.subarray(0, 2).toString('latin1')).toBe('PK');

    await expectNoSidewaysScroll(hr);
    await shot(hr, testInfo, theme, 'outputs-exported');

    // Review S2: the owner retracting an exported run must say the file was not uploaded.
    const ownerContext = await personContext(browser, testInfo, OWNER, theme);
    const owner = await openPage(ownerContext);
    await owner.goto(runPath);
    await expect(owner.getByRole('button', { name: 'Retract this run' })).toBeVisible();
    await expectNoSidewaysScroll(owner);
    await owner.getByRole('button', { name: 'Retract this run' }).click();
    await expect(owner.getByText(/If it was uploaded to the bank, retracting and running again pays everyone twice/)).toBeVisible();
    await owner.getByLabel(/^Comment/).fill('Checking the guard only.');
    await owner.getByRole('button', { name: 'Retract run' }).click();
    await expect(owner.getByText('Confirm the bank file was not uploaded, or keep the run.')).toBeVisible();
    await expect(owner.getByRole('checkbox', { name: /bank file was not uploaded/ })).toBeFocused();
    await expectNoAxeViolations(owner, `retract exported (${theme})`, 'aside[aria-labelledby="approval-title"]');
    await shot(owner, testInfo, theme, 'retract-exported-guard');
    await owner.getByRole('button', { name: 'Keep it' }).click();
    await expect(owner.getByTestId('run-status')).toHaveText('Exported');
    await ownerContext.close();

    // Mark paid, with a bank reference, after a confirmation.
    await hr.getByLabel('Bank reference').fill('SYN-REF-0001');
    await hr.getByRole('button', { name: 'Mark paid', exact: true }).click();
    const dialog = hr.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(hr, `mark paid dialog (${theme})`, 'dialog');
    await dialog.getByRole('button', { name: 'Mark paid' }).click();
    await expect(hr.getByTestId('run-status')).toHaveText('Paid', { timeout: 20_000 });
    await expect(hr.getByTestId('run-paid-summary')).toContainText('SYN-REF-0001');
    // Read-only: no new bank file, no retract; the files still download.
    await expect(hr.getByRole('button', { name: /bank file/i })).toHaveCount(0);
    await expect(hr.getByRole('button', { name: 'Retract this run' })).toHaveCount(0);
    await expect(hr.getByRole('button', { name: 'Payroll register CSV' })).toBeVisible();
    await expectNoAxeViolations(hr, `paid run (${theme})`, '[data-testid="run-outputs"]');
    await expectNoSidewaysScroll(hr);
    await shot(hr, testInfo, theme, 'outputs-paid');
    await hrContext.close();

    // Finance: the reports page shows the run reports; Payments has the reference.
    const financeContext = await personContext(browser, testInfo, FINANCE, theme);
    const finance = await openPage(financeContext);
    await finance.goto('/admin/reports');
    const reports = finance.getByTestId('pay-reports');
    await expect(reports.getByRole('heading', { name: 'Payroll run reports' })).toBeVisible({ timeout: 20_000 });
    await reports.getByRole('textbox', { name: 'From' }).or(reports.getByLabel('From')).fill('2026-01');
    await reports.getByLabel('To').fill('2026-12');
    const table = finance.getByTestId('pay-report-table');
    await expect(table.getByRole('cell', { name: 'Ada Fixture' })).toBeVisible({ timeout: 20_000 });
    await expect(table.getByRole('cell', { name: 'SYN-REF-0001' }).first()).toBeVisible();
    await expect(table.getByRole('cell', { name: '765,250.00' })).toBeVisible();
    await expectNoAxeViolations(finance, `pay reports (${theme})`, '[data-testid="pay-reports"]');
    await expect(table.getByRole('cell', { name: /^Bank file .*-B02$/ }).first()).toBeVisible();
    await shot(finance, testInfo, theme, 'reports-payments');
    const report = await downloadOf(finance, () => reports.getByRole('button', { name: 'Download CSV' }).click());
    expect(report.bytes.toString('utf8')).toContain('SYN-REF-0001');
    // Keyboard: the report buttons are reachable and pressable.
    const annual = reports.getByRole('button', { name: 'Annual tax summary' });
    await annual.focus();
    await finance.keyboard.press('Enter');
    await expect(annual).toHaveAttribute('aria-pressed', 'true');
    await financeContext.close();
  });
}
