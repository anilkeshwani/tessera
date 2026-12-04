import { test as base, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';

/** PANES_DIST points at a build that includes the pane features when the lead has not registered them yet. */
const DIST = process.env.TESSERA_DIST ?? join(process.cwd(), process.env.PANES_DIST ?? 'dist');
export const ORIGIN = 'http://localhost:4173';

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
  '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json',
};

export const test = base.extend<{ app: Page }>({
  app: async ({ context, page }, use) => {
    await context.route(/^https?:\/\/(?!localhost:4173\/)/, (route) => route.abort());
    await context.route(`${ORIGIN}/**`, async (route) => {
      const url = new URL(route.request().url());
      let file = decodeURIComponent(url.pathname);
      if (file === '/' || !extname(file)) file = '/index.html';
      try {
        await route.fulfill({ body: await readFile(join(DIST, file)), contentType: TYPES[extname(file)] ?? 'application/octet-stream' });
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

export async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

export async function seed(page: Page, files: Record<string, string>): Promise<void> {
  await page.evaluate(async (f) => {
    const app = window.__tessera!;
    for (const [p, t] of Object.entries(f)) if (!app.vault.exists(p)) await app.vault.create(p, t);
  }, files);
  // Wait for the index to see the files before panes read it.
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  });
}

export async function reveal(page: Page, pane: string): Promise<void> {
  await page.evaluate((id) => window.__tessera!.workspace.revealPane(id), pane);
}

export async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => window.__tessera!.settings.set('appearance', 'theme', t), theme);
  await page.waitForTimeout(80);
}

export async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${process.env.PANES_SCREENS_DIR ?? 'test-results/panes'}/${name}.png` });
}

export const NOTES: Record<string, string> = {
  'Atlas.md': '---\naliases: [World map]\ntags: [reference]\nstatus: draft\n---\n# Atlas\n\nAn atlas of places.\n\n## Regions\n\nNorth and south.\n\n## Cities\n\nSee [[Paris]].[^1]\n\n[^1]: Footnote about cities.\n',
  'Paris.md': '# Paris\n\nCapital of France, #travel/europe. The Atlas lists it.\n',
  'Journal/2024-01-05.md': '# Day\n\nWent through the atlas again and linked [[Atlas#Cities]].\n\nTodo: plan #travel trip.\n',
  'Ideas.md': '---\ntags: [travel/asia]\nrating: 4\ndone: false\ndate: 2024-02-01\n---\nSome ideas about Paris and maps.\n',
};
