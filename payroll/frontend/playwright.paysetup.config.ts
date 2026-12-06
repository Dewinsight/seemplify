import { defineConfig, devices } from '@playwright/test';

/**
 * SS-16 phase 3: assign -> import -> preview against the real pay setup API
 * (backend/e2e/paySetupStack.js: real routers, in-memory replica set,
 * synthetic HR session). Synthetic data only. Uses ports 5006/5007, so do
 * not run it at the same time as the tax E2E or a local dev server.
 * Needs a production build first: `npm run build`.
 */
export default defineConfig({
  testDir: './e2e-paysetup',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  timeout: 90_000,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'reports/playwright-paysetup', open: 'never' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:5007',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    // Optional: reuse a Chromium already on the machine instead of `npx playwright install`.
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {},
  },
  projects: [
    { name: 'chromium-desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'chromium-mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command: 'node ../backend/e2e/paySetupStack.js',
      url: 'http://127.0.0.1:5006/api/__e2e__/health',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run start',
      url: 'http://127.0.0.1:5007/admin/employees/pay-import',
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
