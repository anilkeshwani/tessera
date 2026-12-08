import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Separate from the root config, whose include pattern (`tests/unit/**`, `src/**`) never matches this folder.
export default defineConfig({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  resolve: { alias: { '@': fileURLToPath(new URL('../../src', import.meta.url)) } },
  define: { __SHELL__: JSON.stringify('web') },
  test: {
    include: ['tests/real-ssh/**/*.test.ts'],
    environment: 'node',
    // A real network makes single tests slow: 200 MiB uploads, the 45 s idle test and 40 s event bursts.
    testTimeout: 900_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
