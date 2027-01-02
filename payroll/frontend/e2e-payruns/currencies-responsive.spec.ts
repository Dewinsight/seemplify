// Source: https://jam.dev/c/2634047a-9c87-4e46-84df-f2487c756f3f
import { expect, test } from '@playwright/test';

/**
 * The Jam: on Settings > Currencies, Chrome says "Page Unresponsive" and the
 * page stays frozen with the pointer on the EUR row. The nightly sync adds a
 * rate for every currency and deletes none, so the page had months of rates
 * to draw. Real currency API, synthetic rates (backend/e2e/payRunsStack.js).
 */
const API = 'http://127.0.0.1:5006/api';
/** 17 August 2026 (the policy's "Last updated" in the Jam) to 1 January 2027. */
const DAYS_OF_RATES = Number(process.env.E2E_RATE_DAYS || 137);
/** The longest the page may ignore the user. Chrome calls it unresponsive far later. */
const LONGEST_FREEZE_MS = 2_000;

type FreezeWindow = Window & { longestFreeze: number };

// The Jam's window. No trace: its page snapshots would count as freezes.
test.use({ viewport: { width: 1366, height: 625 }, trace: 'off' });

/** Long enough for a frozen page to recover, so the test fails on the freeze itself. */
const RECOVERS = { timeout: 90_000 };

test('Currencies stays responsive with months of daily exchange rates', async ({ page, request }) => {
  test.setTimeout(240_000);
  const seeded = await request.post(`${API}/__e2e__/rate-history`, { data: { days: DAYS_OF_RATES } });
  expect(seeded.ok()).toBeTruthy();

  await page.addInitScript(() => {
    localStorage.setItem('accessToken', 'synthetic-owner');
    // The gap between two frames is how long nothing on the page could respond.
    const state = window as unknown as FreezeWindow;
    state.longestFreeze = 0;
    let last = performance.now();
    const frame = () => {
      const now = performance.now();
      state.longestFreeze = Math.max(state.longestFreeze, Math.round(now - last));
      last = now;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });

  await page.goto('/admin/currencies');
  const functional = page.getByLabel('Functional currency');
  await expect(functional).toHaveValue('USD', RECOVERS);
  await expect(page.getByRole('cell', { name: 'USD / NGN', exact: true }).first()).toBeAttached(RECOVERS);

  await page.getByRole('checkbox', { name: /^EUR\s*Euro/ }).hover(RECOVERS);
  await functional.selectOption('NGN', RECOVERS);
  await expect(page.getByRole('checkbox', { name: /^NGN.*Functional$/ })).toBeDisabled(RECOVERS);

  const longestFreeze = await page.evaluate(() => (window as unknown as FreezeWindow).longestFreeze);
  expect(longestFreeze, 'longest time the page ignored the user, in ms').toBeLessThan(LONGEST_FREEZE_MS);
});
