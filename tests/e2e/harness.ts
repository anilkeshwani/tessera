import { test as base, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

// TESSERA_DIST points tests at another build, so parallel builds into dist/ cannot interfere.
const DIST = process.env.TESSERA_DIST ?? join(process.cwd(), process.env.PANES_DIST ?? 'dist');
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
export const test = base.extend<{ app: Page; themeSeed: string | null }>({
  themeSeed: ['', { option: true }],
  app: async ({ context, page, themeSeed }, use) => {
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
    if (themeSeed !== null) {
      await context.addInitScript(({ origin, theme }) => {
        // `self.origin` is "null" in sandboxed frames (the diagram engine), where storage throws.
        if (location.origin !== origin || self.origin !== origin) return;
        if (localStorage.getItem('tessera:last-theme') === null && localStorage.getItem('tessera:layout:last') === null) {
          localStorage.setItem('tessera:last-theme', JSON.stringify(theme.startsWith('builtin:') ? theme.slice(8) : 'vanilla'));
        }
        if (typeof FileSystemDirectoryHandle === 'undefined') return;
        const get = FileSystemDirectoryHandle.prototype.getDirectoryHandle;
        FileSystemDirectoryHandle.prototype.getDirectoryHandle = async function (name, options) {
          const dir = await get.call(this, name, options);
          if (this.name !== 'vaults') return dir;
          const config = await get.call(dir, '.tessera', { create: true });
          const file = await config.getFileHandle('settings.json', { create: true });
          const text = await (await file.getFile()).text();
          let settings;
          try { settings = text ? JSON.parse(text) : {}; } catch { return dir; }
          if (settings?.appearance?.themeName === undefined && settings && typeof settings === 'object') {
            const writer = await file.createWritable();
            settings.appearance = { ...settings.appearance, themeName: theme };
            await writer.write(JSON.stringify(settings));
            await writer.close();
          }
          return dir;
        };
      }, { origin: ORIGIN, theme: themeSeed });
    }
    // CPU_THROTTLE=4 slows the page's CPU to reproduce timing races seen on slower CI runners.
    if (process.env.CPU_THROTTLE) await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU_THROTTLE) });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});

export { expect };

export async function waitForTheme(page: Page, key: string): Promise<void> {
  await page.waitForFunction((k) => {
    const mosaic = document.documentElement.hasAttribute('data-theme-mosaic');
    const css = document.getElementById('tessera-theme')?.textContent ?? '';
    return k === 'builtin:mosaic' ? mosaic : !mosaic && (k ? css.length > 100 : css.length === 0);
  }, key);
}
