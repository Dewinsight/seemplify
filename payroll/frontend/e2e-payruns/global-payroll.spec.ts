import fs from 'fs';
import path from 'path';
import { expect, test, type Page } from '@playwright/test';

/**
 * Companies in more than one country, set up by HR through the screens only:
 * the company, its tax bands and contributions, its staff, then a run,
 * approval, payslip and bank file. People, accounts and companies are made
 * up, and the rates are test values, not advice. The API is the real one
 * (backend/e2e/payRunsStack.js).
 */
const API = 'http://127.0.0.1:5006/api';
const AXE = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');

test.use({ actionTimeout: 15_000 });

test.beforeEach(async ({ context, page, request }) => {
  expect((await request.post(`${API}/__e2e__/reset-global`)).ok()).toBeTruthy();
  await context.addInitScript(() => {
    localStorage.setItem('accessToken', 'synthetic-hr');
    if (!localStorage.getItem('seemplify_theme')) localStorage.setItem('seemplify_theme', 'light');
  });
  // The first-visit page guide drawer: close it whenever it shows.
  const done = page.getByRole('button', { name: 'Done', exact: true });
  await page.addLocatorHandler(done, async () => { await done.click(); });
});

async function expectAccessible(page: Page, label: string) {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { localStorage.setItem('seemplify_theme', value); const root = document.documentElement; root.classList.remove('light', 'dark'); root.classList.add(value); root.dataset.theme = value; }, theme);
    await page.addScriptTag({ content: AXE });
    const violations = await page.evaluate(async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const result = await (window as any).axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] }, rules: { 'document-title': { enabled: false } } });
      return result.violations.map((item: { id: string; nodes: Array<{ target: string[] }> }) => `${item.id}: ${item.nodes.slice(0, 4).map((node) => node.target.join(' ')).join(', ')}`);
    });
    expect(violations, `${label}, ${theme}`).toEqual([]);
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label} scrolls sideways`).toBeLessThanOrEqual(1);
}

/** The whole value can be read: the field is wide enough and inside its box. */
async function expectReadable(page: Page, name: string, minWidth: number) {
  const field = page.getByLabel(name, { exact: false }).first();
  const fits = await field.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const card = node.closest('section')!.getBoundingClientRect();
    return { width: box.width, inside: box.right <= card.right, clipped: node.scrollWidth > node.clientWidth + 1 };
  });
  expect(fits.width, `${name} width`).toBeGreaterThanOrEqual(minWidth);
  expect(fits, name).toMatchObject({ inside: true, clipped: false });
}

async function addCompany(page: Page, company: { name: string; country: string; currency: string }) {
  await page.goto('/admin/settings/companies');
  await page.getByRole('button', { name: 'Add company' }).click();
  const form = page.getByRole('form', { name: 'Add a company' });
  await form.getByLabel('Company name').fill(company.name);
  await form.getByRole('combobox', { name: /^Country/ }).selectOption({ label: company.country });
  await form.getByRole('combobox', { name: /^Currency/ }).selectOption(company.currency);
  await form.getByRole('button', { name: 'Add company' }).click();
  await expect(page.getByRole('status').filter({ hasText: `“${company.name}” is added` })).toBeVisible();
}

async function giveTemplate(page: Page, userId: string, template: string, inputs: Record<string, string>) {
  await page.goto(`/admin/employees/${userId}/pay-setup`);
  await page.getByRole('combobox', { name: 'Template', exact: true }).selectOption({ label: template });
  for (const [label, value] of Object.entries(inputs)) await page.getByLabel(label, { exact: false }).first().fill(value);
  await page.getByRole('button', { name: 'Save pay setup' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
}

test('HR sets up a Rwanda company with its own tax and pays its staff', async ({ page }) => {
  await addCompany(page, { name: 'Example Rwanda Ltd', country: 'Rwanda', currency: 'RWF' });
  await expectAccessible(page, 'Companies');

  // A new template for that company starts from the general one, not Nigeria's.
  await page.getByRole('link', { name: 'New pay template for Example Rwanda Ltd' }).click();
  await expect(page.getByText('Paid in RWF.')).toBeVisible();
  await expect(page.getByRole('radio', { name: /Nigeria/ })).toHaveCount(0);
  await page.getByLabel('Template name').fill('Kigali staff');
  await expectAccessible(page, 'New pay template');
  await expectReadable(page, 'Tax year start month', 100);
  await page.getByRole('button', { name: 'Create template' }).click();
  await page.waitForURL(/pay-templates\/[a-f0-9]{24}$/);

  // Tax bands typed per month, the way the country publishes them.
  await page.getByLabel('Tax band limits for Income tax are for').selectOption('period');
  const addBand = page.getByRole('button', { name: 'Add band' });
  for (let count = 0; count < 3; count += 1) await addBand.click();
  const bands: Array<[string, string]> = [['60,000', '0'], ['100,000', '10'], ['200,000', '20'], ['', '30']];
  for (const [index, [limit, rate]] of Array.from(bands.entries())) {
    if (limit) await page.getByLabel(`Band ${index + 1} upper limit`, { exact: false }).fill(limit);
    await page.getByLabel(`Band ${index + 1} rate in percent`).fill(rate);
  }

  // Pension, without writing a formula.
  for (const [name, payer] of [['Pension', 'employee'], ['Company pension', 'employer']]) {
    await page.getByRole('button', { name: 'Add contribution' }).click();
    const form = page.getByRole('form', { name: 'Add a percentage contribution' });
    await form.getByRole('textbox', { name: /^Name/ }).fill(name);
    await form.getByRole('combobox', { name: /^Who pays it/ }).selectOption(payer);
    await form.getByRole('textbox', { name: /^Percentage/ }).fill('6');
    await form.getByLabel('Paid to (optional)').fill('Example Pension Board');
    await form.getByRole('button', { name: 'Add contribution' }).click();
  }
  await expect(page.getByLabel('Formula for Pension', { exact: true })).toHaveValue('gross * 0.06');
  await page.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved as version 2.' })).toBeVisible();
  // The limits are kept per year, and the history says what changed.
  await page.getByLabel('Tax band limits for Income tax are for').selectOption('year');
  await expect(page.getByLabel('Band 1 upper limit', { exact: false })).toHaveValue('720,000');
  const history = page.getByRole('region', { name: 'Change history' });
  await expect(history).toContainText('Income tax: tax bands changed');
  await expect(history).toContainText('Synthetic HR');
  await expectAccessible(page, 'Pay template editor');
  await expectReadable(page, 'Tax year start month', 85);
  await expectReadable(page, 'Band 3 upper limit', 100);

  await giveTemplate(page, 'syn-rw-01', 'Kigali staff', { 'Basic salary': '500000', 'Other allowance': '100000' });
  await giveTemplate(page, 'syn-rw-02', 'Kigali staff', { 'Basic salary': '50000' });

  await page.goto('/admin/run');
  await page.locator('#run-month').selectOption('1');
  await page.getByRole('button', { name: /^Create January \d{4} run$/ }).click();
  await page.waitForURL(/\/admin\/runs\/[a-f0-9]{24}$/);
  await page.getByRole('button', { name: 'Calculate', exact: true }).click();
  // 40,000 at 10%, 100,000 at 20%, 400,000 at 30%; pension is 6% of 600,000.
  await expect(page.getByTestId('run-tax-syn-rw-01')).toHaveText(/144,000/, { timeout: 20_000 });
  await expect(page.getByTestId('run-net-syn-rw-01')).toHaveText(/420,000/);
  await expect(page.getByTestId('run-cost-syn-rw-01')).toHaveText(/636,000/);
  await expect(page.getByTestId('run-net-syn-rw-02')).toHaveText(/47,000/);
  await expect(page.getByText('Example Rwanda Ltd').first()).toBeVisible();

  await page.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(page.getByTestId('run-status')).toHaveText('Waiting for approval', { timeout: 20_000 });
  await page.getByRole('button', { name: /^Approve/ }).first().click();
  await expect(page.getByTestId('run-status')).toHaveText('Approved', { timeout: 20_000 });
  await expect(page.getByTestId('bank-file-rows')).toHaveText('2');
  await expect(page.getByTestId('bank-file-total')).toHaveText(/467,000/);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Download bank file/ }).click()]);
  const file = fs.readFileSync((await download.path())!, 'utf8');
  expect(file).toContain('SWIFT/BIC');
  expect(file).toContain('4001-TEST-0001');
  expect(file).toMatch(/RWF,420000\.00/);
});

test('a second company pays weekly from a tax year that starts on 6 April', async ({ page }) => {
  await addCompany(page, { name: 'Example Rwanda Ltd', country: 'Rwanda', currency: 'RWF' });
  await addCompany(page, { name: 'Example UK Ltd', country: 'United Kingdom', currency: 'GBP' });
  for (const name of ['Example Rwanda Ltd', 'Example UK Ltd']) {
    await page.goto('/admin/settings/companies');
    await page.getByRole('link', { name: `New pay template for ${name}` }).click();
    await page.getByLabel('Template name').fill(`${name} staff`);
    if (name === 'Example UK Ltd') {
      await page.getByLabel('How often people are paid').selectOption('weekly');
      await page.getByLabel('Tax year start day').selectOption('6');
      await page.getByLabel('Tax year start month').selectOption({ label: 'April' });
    }
    await page.getByRole('button', { name: 'Create template' }).click();
    await page.waitForURL(/pay-templates\/[a-f0-9]{24}$/);
  }
  await page.getByLabel('Band 1 rate in percent').fill('20');
  await page.getByRole('button', { name: 'Save template' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved as version 2.' })).toBeVisible();
  await giveTemplate(page, 'syn-rw-01', 'Example Rwanda Ltd staff', { 'Basic salary': '500000' });
  await giveTemplate(page, 'syn-gb-01', 'Example UK Ltd staff', { 'Basic salary': '300' });

  // One run is one company: choosing both says so and creates nothing.
  await page.goto('/admin/run');
  await page.getByRole('checkbox', { name: /Example UK Ltd staff/ }).check();
  await page.getByRole('checkbox', { name: /Example Rwanda Ltd staff/ }).check();
  await expect(page.getByText('Run them separately.')).toBeVisible();
  await page.getByRole('checkbox', { name: /Example Rwanda Ltd staff/ }).uncheck();

  await page.getByLabel('First day of the pay period').fill('2026-04-06');
  await expect(page.getByText('One week, ending 12 April 2026.')).toBeVisible();
  await expectAccessible(page, 'Run payroll, weekly');
  await page.getByRole('button', { name: 'Create run to 12 April 2026' }).click();
  await page.waitForURL(/\/admin\/runs\/[a-f0-9]{24}$/);
  await expect(page.getByText('Week ending 12 April 2026').first()).toBeVisible();
  await page.getByRole('button', { name: 'Calculate', exact: true }).click();
  await expect(page.getByTestId('run-tax-syn-gb-01')).toHaveText(/60\.00/, { timeout: 20_000 });
  await expect(page.getByTestId('run-row-syn-rw-01')).toHaveCount(0);
});
