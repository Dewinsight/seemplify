import { defineConfig, devices } from '@playwright/test';

/**
 * SS-16 phase 4: pay template runs and multi-level approval against the real
 * pay run API (backend/e2e/payRunsStack.js: real routers, in-memory replica
 * set, stub Identity session for HR, a second HR reviewer, the owner and a
 * Payroll finance approver). Synthetic data only. Uses ports 5006/5007, so
 * do not run it at the same time as another E2E config or a local dev
 * server. Needs a production build first: `npm run build`.
 */
export default defineConfig({
  testDir: './e2e-payruns',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  timeout: 120_000,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'reports/playwright-payruns', open: 'never' }],
  ],
  use: {
    baseURL: 'http://127.0.0.1:5007',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {},
  },
  projects: [
    { name: 'chromium-desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    // 375 wide: the narrowest phone the payroll app supports.
    { name: 'chromium-mobile', use: { ...devices['Pixel 7'], viewport: { width: 375, height: 812 } } },
  ],
  webServer: [
    {
      command: 'node ../backend/e2e/payRunsStack.js',
      url: 'http://127.0.0.1:5006/api/__e2e__/health',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'npm run start',
      url: 'http://127.0.0.1:5007/admin/run',
      reuseExistingServer: true,
      timeout: 60_000,
    },
  ],
});
