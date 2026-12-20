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
    launchOptions: process.env.E2E_CHROMIUM_PATH ? { executablePath: process.env.E2E_CHROMIUM_PATH } : {},
  },
  metadata: { lang },
});
