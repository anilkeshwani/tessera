import { defineConfig, devices } from '@playwright/test';

// Chromium's own sandbox cannot start inside the macOS Seatbelt sandbox used for local runs.
const launchOptions = { args: ['--no-sandbox', '--disable-gpu', '--single-process', '--no-zygote'] };

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  workers: 2,
  reporter: [['list']],
  use: { launchOptions, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, launchOptions } },
    { name: 'mobile', use: { ...devices['Pixel 7'], launchOptions } },
  ],
});
