import { defineConfig, devices } from '@playwright/test';
import { API_PORT, BROWSER_ADMIN_EMAIL, BROWSER_ADMIN_PASSWORD, WEB_PORT } from './e2e/support/env.ts';

export default defineConfig({
  testDir: './e2e',
  // One at a time: every test drives the same backend and database.
  workers: 1,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${String(WEB_PORT)}`,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // seed:admin first, so the tests have an admin even right after test:e2e emptied users.
      command: 'npm run build && npm run seed:admin && node dist/main.js',
      cwd: '../backend',
      url: `http://127.0.0.1:${String(API_PORT)}/api/v1/health`,
      // Many sign-ins from one address in a minute: the dev limit would answer 429.
      env: {
        PORT: String(API_PORT),
        RATE_LIMIT_MAX: '10000',
        RATE_LIMIT_AUTH_MAX: '10000',
        ADMIN_EMAIL: BROWSER_ADMIN_EMAIL,
        ADMIN_PASSWORD: BROWSER_ADMIN_PASSWORD,
        // Reset emails must link to this frontend, not the dev one.
        FRONTEND_URL: `http://localhost:${String(WEB_PORT)}`,
      },
      reuseExistingServer: false,
      timeout: 240_000,
    },
    {
      command: `npm run dev -- --port ${String(WEB_PORT)} --strictPort`,
      url: `http://localhost:${String(WEB_PORT)}`,
      env: { API_TARGET: `http://localhost:${String(API_PORT)}` },
      reuseExistingServer: false,
    },
  ],
});
