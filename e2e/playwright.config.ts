import { defineConfig } from '@playwright/test';

const lang = process.env.E2E_LANG === 'vi' ? 'vi' : 'en';

export default defineConfig({
  testDir: './tests',
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: `playwright-report/${lang}` }]],
  globalSetup: './support/global-setup.ts',
  use: {
    baseURL: 'http://localhost:8080',
    locale: lang === 'vi' ? 'vi-VN' : 'en-US',
    trace: 'retain-on-failure',
    // Optional: a Chromium that is already installed (when the one Playwright expects is not downloaded).
    // E2E_SLOWMO=<ms> slows every browser action, to watch a headed run (`npx playwright test --headed`).
    launchOptions: {
      ...(process.env.E2E_CHROMIUM_PATH ? { executablePath: process.env.E2E_CHROMIUM_PATH } : {}),
      slowMo: Number(process.env.E2E_SLOWMO) || 0,
    },
  },
  metadata: { lang },
});
