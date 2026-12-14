import { defineConfig, devices } from '@playwright/test'

// Recruiting workspace E2E against a running local stack + dev server (see
// docs/maintenance/local-stack.md). No webServer: start them yourself, then
//   RECRUITING_E2E_BASE_URL=http://localhost:3102 pnpm test:recruiting:e2e
// The dev server must run with DEV_AUTH_BYPASS=true as a member with recruiting access and the
// synthetic fixture (tests/fixtures/recruiting.mjs) loaded into the selected semester.
// pipeline-mail.e2e.ts additionally needs RECRUITING_E2E_FAKE_MAILGUN and RECRUITING_E2E_MAIL_CYCLE
// (see docs/architecture/recruiting.md, "End to end locally").
export default defineConfig({
  testDir: './tests/recruiting-e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: 'list',
  use: {
    baseURL: process.env.RECRUITING_E2E_BASE_URL ?? 'http://localhost:3102',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
    viewport: { width: 1440, height: 900 },
    // Optional: a preinstalled Chromium when the bundled browser is not downloaded.
    launchOptions: process.env.RECRUITING_E2E_CHROMIUM ? { executablePath: process.env.RECRUITING_E2E_CHROMIUM } : {},
  },
  outputDir: 'test-results/recruiting-e2e',
})
