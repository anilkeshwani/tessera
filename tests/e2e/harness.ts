import { test as base, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

// TESSERA_DIST points tests at another build, so parallel builds into dist/ cannot interfere.
const DIST = process.env.TESSERA_DIST ?? join(process.cwd(), 'dist');
export const ORIGIN = 'http://localhost:4173';

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json',
};

/**
 * Serves the built app from dist/ by intercepting requests, because the sandbox cannot bind
 * ports. `localhost` keeps the page a secure context, so OPFS and service workers behave.
 */
export const test = base.extend<{ app: Page }>({
  app: async ({ context, page }, use) => {
    // Tests never touch the network: embedded web pages and remote images are blocked.
    await context.route(/^https?:\/\/(?!localhost:4173\/)/, (route) => route.abort());
    await context.route(`${ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url());
      let file = decodeURIComponent(url.pathname);
      if (file === '/' || !extname(file)) file = '/index.html';
      try {
        const body = await readFile(join(DIST, file));
        await route.fulfill({ body, contentType: TYPES[extname(file)] ?? 'application/octet-stream' });
      } catch {
        await route.fulfill({ status: 404, body: 'not found' });
      }
    });
    // CPU_THROTTLE=4 slows the page's CPU to reproduce timing races seen on slower CI runners.
    if (process.env.CPU_THROTTLE) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU_THROTTLE) });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});

export { expect };
