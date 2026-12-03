import { defineConfig, devices } from '@playwright/test';

// Chromium's own sandbox cannot start inside the macOS Seatbelt sandbox used for local agent runs.
// Single-process mode cannot run a second test in the same worker, so those runs use one worker per file.
const sandboxed = process.env.TESSERA_SANDBOX === '1';
const launchOptions = sandboxed ? { args: ['--no-sandbox', '--disable-gpu', '--single-process', '--no-zygote'] } : {};

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  workers: 2,
  reporter: [['list']],
  // The production build registers a service worker; tests that exercise it opt in with test.use.
  use: { launchOptions, trace: 'retain-on-failure', screenshot: 'only-on-failure', serviceWorkers: 'block' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, launchOptions } },
    { name: 'mobile', use: { ...devices['Pixel 7'], launchOptions } },
  ],
});
