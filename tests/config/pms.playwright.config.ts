import { defineConfig, devices } from '@playwright/test';

export const READ_ONLY_MODE = process.env.READ_ONLY_MODE !== 'false';
export const USE_CDP =
  process.env.PMS_USE_CDP !== 'false' && !process.env.PMS_STORAGE_STATE;

export default defineConfig({
  testDir: '..',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 12_000,
  },
  outputDir: '../../test-results',
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: '../../playwright-report' }],
    ['json', { outputFile: '../../test-results/pms-audit-results.json' }],
  ],
  use: {
    baseURL: process.env.PMS_BASE_URL || 'https://pms.hotel7days.com',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 25_000,
    storageState: process.env.PMS_STORAGE_STATE || undefined,
  },
  projects: [
    {
      name: 'desktop-reception-1440',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'iphone-11-safari-375',
      use: USE_CDP
        ? {
            browserName: 'chromium',
            viewport: { width: 375, height: 812 },
            deviceScaleFactor: 2,
            isMobile: true,
            hasTouch: true,
            userAgent: devices['iPhone 11'].userAgent,
          }
        : {
            ...devices['iPhone 11'],
            browserName: 'webkit',
            viewport: { width: 375, height: 812 },
          },
    },
  ],
});

export { test, expect } from '../helpers/pms-safety-guard';
