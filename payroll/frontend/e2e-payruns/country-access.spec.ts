import fs from 'fs';
import path from 'path';
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';

/**
 * Group HR sees every country on one page; HR for Rwanda sees Rwanda only,
 * in the menu, on every page and by address. Companies, people and accounts
 * are made up. The API is the real one (backend/e2e/payRunsStack.js).
 */
const API = 'http://127.0.0.1:5006/api';
const AXE = fs.readFileSync(path.join(__dirname, '..', 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');

test.use({ actionTimeout: 15_000 });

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

async function send(request: APIRequestContext, method: 'POST' | 'PUT', route: string, data: unknown) {
  const response = await request.fetch(`${API}/payroll${route}`, { method, data, headers: { authorization: 'Bearer synthetic-hr' } });
  expect(response.ok(), `${method} ${route}: ${await response.text()}`).toBeTruthy();
  return response.json();
}

/** January 2026: Rwanda calculated, and the UK too when asked. */
async function build(request: APIRequestContext, { ukCalculated = false } = {}) {
  expect((await request.post(`${API}/__e2e__/reset-global`)).ok()).toBeTruthy();
  const made: Record<string, { company: { id: string }; template: { id: string } }> = {};
  for (const [name, countryCode, currency] of [['Example Rwanda Ltd', 'RW', 'RWF'], ['Example UK Ltd', 'GB', 'GBP']]) {
    const { company } = await send(request, 'POST', '/pay-templates/companies', { name, countryCode, currency });
    const { template } = await send(request, 'POST', '/pay-templates', { starter: 'simple', name: `${countryCode} staff`, employerEntityId: company.id });
    made[countryCode] = { company, template };
  }
  const assign = (userId: string, country: string, basic: string) => send(request, 'PUT', `/pay-setup/employees/${userId}`, { templateId: made[country].template.id, payInputs: { basic }, expectedRevision: 0 });
  await assign('syn-rw-01', 'RW', '500000');
  await assign('syn-gb-01', 'GB', '3000');
  const draft = await send(request, 'POST', '/pay-runs', { year: 2026, month: 1, templateIds: [made.RW.template.id] });
  const rwandaRun = await send(request, 'POST', `/pay-runs/${draft.id}/calculate`, { expectedRevision: draft.revision });
  const ukRun = await send(request, 'POST', '/pay-runs', { year: 2026, month: ukCalculated ? 1 : 2, templateIds: [made.GB.template.id] });
  if (ukCalculated) await send(request, 'POST', `/pay-runs/${ukRun.id}/calculate`, { expectedRevision: ukRun.revision });
  return { ukTemplateId: made.GB.template.id, rwandaRun, ukRun };
}

async function signIn(context: BrowserContext, page: Page, person: string) {
  await context.addInitScript((token) => {
    localStorage.setItem('accessToken', token);
    if (!localStorage.getItem('seemplify_theme')) localStorage.setItem('seemplify_theme', 'light');
  }, person);
  const done = page.getByRole('button', { name: 'Done', exact: true });
  await page.addLocatorHandler(done, async () => { await done.click(); });
}

async function showJanuary(page: Page) {
  await page.goto('/admin/group');
  await page.getByLabel('Year').selectOption('2026');
  await page.getByLabel('Month', { exact: true }).selectOption({ label: 'January' });
  await expect(page.getByRole('heading', { name: 'Total for January 2026' })).toBeVisible();
}

test('group HR sees every country, its company and how far along payroll is', async ({ context, page, request }, info) => {
  const { rwandaRun } = await build(request);
  await signIn(context, page, 'synthetic-hr');
  await showJanuary(page);
  const table = page.getByRole('table', { name: /January 2026 by country/ });
  await expect(table.getByRole('rowheader', { name: /^Rwanda/ })).toBeVisible();
  await expect(table.getByRole('rowheader', { name: /^United Kingdom/ })).toBeVisible();
  const rwanda = table.getByRole('row', { name: /Example Rwanda Ltd/ });
  await expect(rwanda).toContainText('In progress');
  await expect(rwanda).toContainText('RWF 500,000.00');
  await expect(table.getByRole('row', { name: /Example UK Ltd/ })).toContainText('Not started');
  await expect(page.getByTestId('group-gross')).toHaveText('RWF 500,000.00');
  await expectAccessible(page, 'Payroll by country');
  await page.screenshot({ path: info.outputPath('payroll-by-country.png'), fullPage: true });

  await page.getByRole('link', { name: 'See who' }).click();
  await expect(page.getByRole('heading', { name: 'Staff pay' })).toBeVisible();
  await expect(page.getByLabel('Show')).toHaveValue('unassigned');
  await expect(page.getByRole('listitem').filter({ hasText: 'Manzi Sample' })).toBeVisible();

  await showJanuary(page);
  await page.getByRole('link', { name: rwandaRun.runNumber }).click();
  await expect(page.getByRole('heading', { name: 'January 2026' })).toBeVisible();

  await page.goto('/admin/group');
  await page.getByLabel('Year').selectOption('2026');
  await page.getByLabel('Month', { exact: true }).selectOption({ label: 'January' });
  await page.getByRole('button', { name: 'Previous month' }).click();
  await expect(page.getByRole('heading', { name: 'Total for December 2025' })).toBeVisible();
  await expect(page.getByText('No payroll is calculated for this month yet.')).toBeVisible();
});

test('two currencies with no exchange rate: the page says so and shows no zero total', async ({ context, page, request }) => {
  await build(request, { ukCalculated: true });
  await signIn(context, page, 'synthetic-hr');
  await showJanuary(page);
  await expect(page.getByRole('note')).toContainText('There is no total yet for pay in GBP and RWF');
  await expect(page.getByTestId('group-gross')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Add the rate' })).toBeVisible();
});

test('HR for Rwanda sees and runs Rwanda only', async ({ context, page, request }, info) => {
  const { ukTemplateId, ukRun } = await build(request);
  await signIn(context, page, 'synthetic-hr-rw');
  await showJanuary(page);
  await expect(page.getByText('Your companies in Rwanda')).toBeVisible();
  await expect(page.getByRole('rowheader', { name: /^Rwanda/ })).toBeVisible();
  await expect(page.getByText(/United Kingdom|Example UK/)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('rwanda-only.png'), fullPage: true });

  // The menu has the pages that work for them, and not the ones that cover everyone.
  const phone = (page.viewportSize()?.width || 0) < 1024;
  if (phone) await page.getByRole('button', { name: 'Open menu' }).click();
  const menu = phone ? page.getByRole('navigation', { name: 'Menu' }) : page.getByRole('navigation').first();
  const shown: string[] = [];
  for (const group of ['Payroll', 'Employees', 'Reports', 'Settings']) {
    await menu.getByRole('button', { name: group, exact: true }).click();
    shown.push(...(await menu.getByRole('link').allInnerTexts()).map((text) => text.trim()));
  }
  for (const name of ['Payroll by country', 'Run Payroll', 'Staff pay', 'Companies', 'Pay Templates']) expect(shown).toContain(name);
  for (const name of ['All Employees', 'Analytics', 'Bank changes', 'Currencies', 'Move to Pay templates']) expect(shown).not.toContain(name);

  await page.goto('/admin/staff-pay');
  await expect(page.getByText('2 of 2 people')).toBeVisible();
  await expect(page.getByText('Robin Testcase')).toHaveCount(0);
  await expectAccessible(page, 'Staff pay');
  await page.screenshot({ path: info.outputPath('staff-pay.png'), fullPage: true });
  await page.getByRole('link', { name: 'Set up pay for Manzi Sample' }).click();
  await page.getByRole('combobox', { name: 'Template', exact: true }).selectOption({ label: 'RW staff' });
  await expect(page.getByRole('combobox', { name: 'Template', exact: true }).locator('option', { hasText: 'GB staff' })).toHaveCount(0);
  await page.getByLabel('Basic', { exact: false }).first().fill('300000');
  await page.getByRole('button', { name: 'Save pay setup' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  await page.getByRole('link', { name: 'Staff pay', exact: true }).first().click();
  await expect(page.getByRole('link', { name: 'Edit pay for Manzi Sample' })).toBeVisible();

  // By address: refused, or not found.
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Your payroll' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('home.png'), fullPage: true });
  await page.goto('/admin/employees');
  await page.waitForURL('**/admin/staff-pay');
  await page.goto('/admin/analytics');
  await page.waitForURL('**/admin/group');
  for (const address of ['/admin/currencies', '/admin/settings/payroll-engine', '/admin/settings/payroll-workflow', '/admin/settings/tax']) {
    await page.goto(address);
    await expect(page.getByRole('heading', { name: 'This page covers every country' }), address).toBeVisible();
  }
  await page.goto(`/admin/runs/${ukRun.id}`);
  await expect(page.getByText('This payroll run does not exist')).toBeVisible();
  await page.goto(`/admin/settings/pay-templates/${ukTemplateId}`);
  await expect(page.getByText('This pay template doesn’t exist')).toBeVisible();
  await page.goto('/admin/employees/syn-gb-01/pay-setup');
  await expect(page.getByText('This person is not in a country you work on')).toBeVisible();

  await page.goto('/admin/runs');
  await expect(page.getByRole('link', { name: /January 2026/ })).toBeVisible();
  await expect(page.getByText('could not be loaded')).toHaveCount(0);
  await page.goto('/admin/reports');
  await expect(page.getByRole('heading', { name: 'Payroll run reports' })).toBeVisible();

  // And the job itself: a run for both Rwanda staff.
  await page.goto('/admin/run');
  await expect(page.getByText('GB staff')).toHaveCount(0);
  await page.getByRole('button', { name: /^Create .* run$/ }).click();
  await page.waitForURL(/runs\/[a-f0-9]{24}$/);
  await page.getByRole('button', { name: 'Calculate', exact: true }).click();
  await expect(page.getByTestId('run-summary-gross')).toHaveText('RWF 800,000.00');
});
