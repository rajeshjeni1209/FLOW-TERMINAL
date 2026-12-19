import { defineConfig, devices } from '@playwright/test';

/*
 * Browser tests against the running app with REAL Sahi data (no mocks — project rule 1).
 * - Uses the Chrome already installed on Windows (channel 'chrome'), so no browser download is needed.
 *   On a machine without Chrome: `npx playwright install chromium` and set E2E_BROWSER=chromium.
 * - Reuses `npm run dev` if it is already running; otherwise starts it.
 * - One worker: parallel browsers add CPU and Sahi load, and a stalled server misses Sahi's ping (close 4408).
 * - Tests only read and navigate. They never place paper or real orders and never touch the Auto Trade screen.
 */
const channel = process.env.E2E_BROWSER === 'chromium' ? undefined : 'chrome';

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  // One retry: the long-running dev servers occasionally drop a connection (seen as ERR_CONNECTION_TIMED_OUT /
  // 502 while tsx restarts). A test that only passes on the retry is reported as "flaky", not hidden.
  retries: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:5173',
    // Signed in once by global-setup (E2E_PASSWORD or APP_DEFAULT_PASSWORD from .env).
    storageState: '.auth/state.json',
    channel,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off'
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel, viewport: { width: 1600, height: 1000 } } },
    { name: 'laptop', use: { ...devices['Desktop Chrome'], channel, viewport: { width: 1280, height: 800 } }, grep: /@layout/ },
    { name: 'phone', use: { ...devices['Pixel 7'], channel }, grep: /@layout/ }
  ],
  webServer: {
    command: 'npm run dev',
    cwd: '../..',
    url: 'http://127.0.0.1:5173',
    reuseExistingServer: true,
    timeout: 180_000
  }
});
