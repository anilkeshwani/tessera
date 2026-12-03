import { defineConfig } from '@playwright/test';

// Launches the real Electron app, so it needs a GUI session and runs outside the agent command sandbox.
export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.ts/,
  timeout: 120_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  outputDir: '../../test-results/electron-artifacts',
});
