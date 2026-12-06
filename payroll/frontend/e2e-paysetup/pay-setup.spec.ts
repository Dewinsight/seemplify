import path from 'path';
import { expect, test, type Page } from '@playwright/test';

/**
 * SS-16 phase 3 acceptance: assign a pay template to one employee, import the
 * 10-synthetic-employee CSV, and check the previews. Real API (see
 * backend/e2e/paySetupStack.js), synthetic data only.
 */
const API = 'http://127.0.0.1:5006/api';
const AUTH = { authorization: 'Bearer synthetic-e2e-hr' };
const FIXTURE_CSV = path.join(__dirname, '..', '..', 'backend', 'services', '__tests__', 'fixtures', 'pay-setup-10-synthetic.csv');
const TEMPLATE_NAME = 'Nigeria – Standard staff';
// Fixture A (spec 13): monthly, Lagos, rent relief from 1,200,000.00 annual rent.
const FIXTURE_A: Record<string, string> = {
  basic: '500000.00',
  housing: '300000.00',
  transport: '200000.00',
  annual_rent: '1200000.00',
  tax_id: 'TEST-TIN-0001',
  pfa: 'Example PFA One',
  rsa_pin: 'PEN000000000001',
  nhf_number: 'TEST-NHF-0001',
};

async function signIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('accessToken', 'synthetic-e2e-hr');
    localStorage.setItem('payroll:viewMode', 'admin');
  });
  // The first-visit page guide drawer: close it whenever it shows.
  const done = page.getByRole('button', { name: 'Done', exact: true });
  await page.addLocatorHandler(done, async () => { await done.click(); });
}

async function expectFixtureAPreview(page: Page) {
  await expect(page.getByTestId('preview-total-tax')).toHaveText('NGN 142,250.00', { timeout: 15_000 });
  await expect(page.getByTestId('preview-total-net')).toHaveText('NGN 765,250.00');
  await expect(page.getByTestId('preview-total-employerCost')).toHaveText('NGN 1,120,000.00');
}

test.beforeEach(async ({ page, request }) => {
  expect((await request.post(`${API}/__e2e__/reset`)).ok()).toBeTruthy();
  const created = await request.post(`${API}/payroll/pay-templates`, { headers: AUTH, data: { starter: 'ng-standard' } });
  expect(created.status()).toBe(201);
  expect((await created.json()).template.name).toBe(TEMPLATE_NAME);
  await signIn(page);
});

test('assign one employee, import the 10-employee CSV, preview the pay', async ({ page }) => {
  // 1. Assign: one employee from their pay setup screen, with a live preview.
  await page.goto('/admin/employees/syn-user-01/pay-setup');
  await expect(page.getByRole('heading', { level: 1, name: 'Ada Fixture' })).toBeVisible();
  await page.getByLabel('Template', { exact: true }).selectOption({ label: TEMPLATE_NAME });
  await expect(page.locator('#pay-input-basic')).toBeVisible();
  for (const [key, value] of Object.entries(FIXTURE_A)) await page.locator(`#pay-input-${key}`).fill(value);
  await page.locator('#pay-input-state_of_residence').selectOption('LA');
  await expectFixtureAPreview(page);
  await page.getByRole('button', { name: 'Save pay setup' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toContainText(TEMPLATE_NAME);

  // 2. Import: the other nine from the CSV (row 1 is the same as what was just saved).
  await page.getByRole('link', { name: 'Import from CSV' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Import pay setup from CSV' })).toBeVisible();
  await page.locator('#import-file').setInputFiles(FIXTURE_CSV);
  const review = page.getByRole('heading', { name: 'Check pay-setup-10-synthetic.csv' });
  await expect(review).toBeFocused();
  await expect(page.getByTestId('import-count-assign')).toHaveText('9');
  await expect(page.getByTestId('import-count-unchanged')).toHaveText('1');
  await expect(page.getByTestId('import-count-invalid')).toHaveText('0');
  await expect(page.getByTestId('import-row-2')).toContainText('No change');
  await page.getByRole('button', { name: 'Import 9 changes' }).click();
  await expect(page.getByRole('heading', { name: 'Imported pay-setup-10-synthetic.csv' })).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: '9 employees assigned' })).toBeVisible();

  // Importing the same file again changes nothing (idempotent).
  await page.getByRole('button', { name: 'Import another file' }).click();
  await page.locator('#import-file').setInputFiles(FIXTURE_CSV);
  await expect(page.getByTestId('import-count-unchanged')).toHaveText('10');
  await expect(page.getByTestId('import-count-assign')).toHaveText('0');

  // 3. The employees list shows each employee's template.
  await page.getByRole('button', { name: 'Choose another file' }).click();
  await page.getByRole('link', { name: 'Employees', exact: true }).click();
  const card = page.getByTestId('pay-setup-syn-user-10');
  await expect(card).toContainText(TEMPLATE_NAME);
  await expect(card).toContainText('Ready');

  // 4. Preview: an imported employee's pay, from the saved setup.
  await page.goto('/admin/employees/syn-user-01/pay-setup');
  await expect(page.getByLabel('Template', { exact: true })).toHaveValue(/.+/);
  await expectFixtureAPreview(page);
});

test('a file with a bad row shows the row number and imports nothing', async ({ page }) => {
  const fs = await import('fs');
  const csv = fs.readFileSync(FIXTURE_CSV, 'utf8').replace('SYN-003,', 'SYN-003X,');
  await page.goto('/admin/employees/pay-import');
  await page.locator('#import-file').setInputFiles({ name: 'bad-row.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') });
  await expect(page.getByTestId('import-count-invalid')).toHaveText('1');
  await expect(page.getByTestId('import-row-4')).toContainText('Needs fixing');
  await expect(page.getByRole('button', { name: 'Import', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByRole('button', { name: 'Download problems' })).toBeVisible();
});

test('a CSV saved by Windows Excel (windows-1252) imports by template_id', async ({ page, request }) => {
  const fs = await import('fs');
  const templates = await (await request.get(`${API}/payroll/pay-templates`, { headers: AUTH })).json();
  const templateId = String(templates.templates[0].id);
  // Excel keeps the en dash as the single byte 0x96 and may mangle the name; the id still matches.
  const lines = fs.readFileSync(FIXTURE_CSV, 'utf8').trim().split(/\r?\n/);
  const csv = [`${lines[0]},template_id`, ...lines.slice(1).map((line) => `${line},${templateId}`)].join('\r\n');
  const parts = csv.split('–');
  const buffer = Buffer.concat(parts.flatMap((part, index) => (index === 0 ? [Buffer.from(part, 'latin1')] : [Buffer.from([0x96]), Buffer.from(part, 'latin1')])));
  expect(buffer.includes(0x96)).toBeTruthy();
  await page.goto('/admin/employees/pay-import');
  await page.locator('#import-file').setInputFiles({ name: 'excel-1252.csv', mimeType: 'text/csv', buffer });
  await expect(page.getByTestId('import-count-invalid')).toHaveText('0');
  await expect(page.getByTestId('import-count-assign')).toHaveText('10');
});

test('bulk assign from the employees list: confirm once, see who needs fixing', async ({ page }) => {
  let posts = 0;
  page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/pay-setup/bulk-assign')) posts += 1; });
  await page.goto('/admin/employees');
  await page.getByRole('checkbox', { name: 'Select Ada Fixture for a pay template' }).check();
  await page.getByRole('checkbox', { name: 'Select Bayo Sample for a pay template' }).check();
  const bar = page.getByRole('region', { name: 'Assign a pay template to the selected employees' });
  await expect(bar).toContainText('2 selected');
  await expect(bar.getByLabel('Pay template')).toHaveValue(/.+/);
  await bar.getByRole('button', { name: 'Assign template' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`Move 2 employees to “${TEMPLATE_NAME}”?`);
  // A double-click on confirm sends one request.
  await dialog.getByRole('button', { name: 'Assign template' }).dblclick();
  // Nobody has pay inputs yet, so the move is refused as a whole and lists both.
  const alert = bar.getByRole('alert');
  await expect(alert.getByRole('link', { name: 'Ada Fixture' })).toBeVisible();
  await expect(alert.getByRole('link', { name: 'Bayo Sample' })).toBeVisible();
  expect(posts).toBe(1);
});

test('a double-click on save sends one request', async ({ page }) => {
  let puts = 0;
  page.on('request', (req) => { if (req.method() === 'PUT' && req.url().includes('/pay-setup/employees/')) puts += 1; });
  await page.goto('/admin/employees/syn-user-01/pay-setup');
  await page.getByLabel('Template', { exact: true }).selectOption({ label: TEMPLATE_NAME });
  for (const [key, value] of Object.entries(FIXTURE_A)) await page.locator(`#pay-input-${key}`).fill(value);
  await page.locator('#pay-input-state_of_residence').selectOption('LA');
  await page.getByRole('button', { name: 'Save pay setup' }).dblclick();
  await expect(page.getByRole('status').filter({ hasText: 'Saved.' })).toBeVisible();
  expect(puts).toBe(1);
});

test('the live preview reads amounts as save does and names fields by their label', async ({ page }) => {
  await page.goto('/admin/employees/syn-user-01/pay-setup');
  await page.getByLabel('Template', { exact: true }).selectOption({ label: TEMPLATE_NAME });
  for (const [key, value] of Object.entries(FIXTURE_A)) await page.locator(`#pay-input-${key}`).fill(value);
  await page.locator('#pay-input-state_of_residence').selectOption('LA');
  // Thousands separators: the same pay as 1200000.00 (QA F2).
  await page.locator('#pay-input-annual_rent').fill('1,200,000.00');
  await expectFixtureAPreview(page);
  // Three decimals: an error that names the field, as save would refuse it (QA F3).
  await page.locator('#pay-input-annual_rent').fill('1200000.005');
  await expect(page.getByText('Can’t calculate yet')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/Annual rent paid must be an amount/)).toBeVisible();
  await expect(page.getByText(/"annual_rent"/)).toHaveCount(0);
});

test('the employees list link names start with their visible text (WCAG 2.5.3)', async ({ page }) => {
  await page.goto('/admin/employees');
  const card = page.getByTestId('pay-setup-syn-user-01');
  await expect(card.getByRole('link')).toHaveAccessibleName('Assign pay template for Ada Fixture');
});

test('a windows-1252 file without template_id matches by name: the decoder turns 0x96 into an en dash', async ({ page }) => {
  const fs = await import('fs');
  // No template_id column: the row only matches if byte 0x96 is read as "–" (delta review D3).
  const csv = fs.readFileSync(FIXTURE_CSV, 'utf8').trim().split(/\r?\n/).join('\r\n');
  const parts = csv.split('–');
  expect(parts.length).toBeGreaterThan(1);
  const buffer = Buffer.concat(parts.flatMap((part, index) => (index === 0 ? [Buffer.from(part, 'latin1')] : [Buffer.from([0x96]), Buffer.from(part, 'latin1')])));
  expect(buffer.includes(Buffer.from('template_id'))).toBeFalsy();
  await page.goto('/admin/employees/pay-import');
  await page.locator('#import-file').setInputFiles({ name: 'excel-1252-by-name.csv', mimeType: 'text/csv', buffer });
  await expect(page.getByTestId('import-count-invalid')).toHaveText('0');
  await expect(page.getByTestId('import-count-assign')).toHaveText('10');
});

test('an assigned row link names the template and state apart, then the employee', async ({ page, request }) => {
  const templates = await (await request.get(`${API}/payroll/pay-templates`, { headers: AUTH })).json();
  const saved = await request.put(`${API}/payroll/pay-setup/employees/syn-user-01`, {
    headers: AUTH,
    data: { templateId: String(templates.templates[0].id), payInputs: { ...FIXTURE_A, state_of_residence: 'LA' }, expectedRevision: 0 },
  });
  expect(saved.status()).toBe(200);
  await page.goto('/admin/employees');
  await expect(page.getByTestId('pay-setup-syn-user-01').getByRole('link')).toHaveAccessibleName(`${TEMPLATE_NAME}, Ready: pay setup for Ada Fixture`);
});
