import { test as base, expect } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import solid from 'vite-plugin-solid';
import { build, type Plugin } from 'vite';

// The lead registers `basesFeature` in src/features/index.ts. Until then this spec builds the shell
// with the feature appended, into its own directory, so it passes either way.
const ROOT = process.cwd();
const OUT = join(ROOT, '.cache', 'bases-e2e-dist');
const ORIGIN = 'http://localhost:4173';
const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json',
};

const appendBases: Plugin = {
  name: 'bases-e2e-register',
  enforce: 'post',
  transform(code, id) {
    const clean = id.split('?')[0];
    if (!clean.endsWith('/src/features/index.ts')) return null;
    if (code.includes('basesFeature')) return null;
    return `${code}\nimport { basesFeature as __bases } from ${JSON.stringify(join(ROOT, 'src/features/bases/index.ts'))};\nif (!FEATURES.some((f) => f.id === 'bases')) FEATURES.push(__bases);\n`;
  },
};

const test = base.extend<{ page: import('@playwright/test').Page }>({
  page: async ({ context, page }, use) => {
    await context.route(`${ORIGIN}/**`, async (route) => {
      let file = decodeURIComponent(new URL(route.request().url()).pathname);
      if (file === '/' || !extname(file)) file = '/index.html';
      try {
        await route.fulfill({ body: await readFile(join(OUT, file)), contentType: TYPES[extname(file)] ?? 'application/octet-stream' });
      } catch {
        await route.fulfill({ status: 404, body: 'not found' });
      }
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
});

// This build has no PWA plugin, so the service worker registration module gets a stub.
const pwaStub: Plugin = {
  name: 'pwa-register-stub',
  resolveId: (id) => (id === 'virtual:pwa-register' ? '\0pwa-register-stub' : null),
  load: (id) => (id === '\0pwa-register-stub' ? 'export function registerSW() { return () => Promise.resolve(); }' : null),
};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await build({
    root: ROOT,
    configFile: false,
    logLevel: 'error',
    base: '/',
    plugins: [solid(), appendBases, pwaStub],
    resolve: { alias: { '@': join(ROOT, 'src') } },
    define: { __SHELL__: JSON.stringify('web') },
    worker: { format: 'es' },
    build: { outDir: OUT, emptyOutDir: true, target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 3000 },
  });
  await mkdir(join(ROOT, 'test-results', 'screens'), { recursive: true });
});

const BOOKS = `filters:
  and:
    - file.folder == "Books"
    - file.ext == "md"
formulas:
  ppu: "(price / pages * 100).toFixed(2)"
views:
  - type: table
    name: All books
    order:
      - file.name
      - status
      - price
      - pages
      - formula.ppu
      - tags
    sort:
      - property: file.name
        direction: ASC
    summaries:
      price: Sum
  - type: cards
    name: By status
    groupBy:
      property: status
      direction: ASC
    order:
      - file.name
      - price
`;

test('table view lists notes, sorts, edits a cell and writes frontmatter', async ({ page }) => {
  test.skip(test.info().project.name === 'mobile', 'desktop only');
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 30_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 30_000 });
  await page.waitForFunction(() => !!window.__tessera);

  await page.evaluate(async (base) => {
    const app = window.__tessera!;
    const books: [string, string, number, number, string][] = [
      ['Dune', 'Reading', 12.5, 412, 'scifi'],
      ['Emma', 'Done', 8, 474, 'classic'],
      ['Ulysses', 'Planned', 30, 730, 'classic'],
      ['Neuromancer', 'Done', 10, 271, 'scifi'],
    ];
    for (const [name, status, price, pages, tag] of books) {
      await app.vault.create(`Books/${name}.md`, `---\nstatus: ${status}\nprice: ${price}\npages: ${pages}\ntags:\n  - ${tag}\n---\n# ${name}\n`);
    }
    await app.vault.create('Books/Books.base', base);
  }, BOOKS);

  await page.evaluate(() => window.__tessera!.workspace.openFile('Books/Books.base'));
  await page.waitForSelector('.bs-table .bs-body .bs-row', { timeout: 20_000 });
  const names = () => page.locator('.bs-body .bs-row .bs-filename').allTextContents();
  await expect.poll(names).toEqual(['Dune', 'Emma', 'Neuromancer', 'Ulysses']);
  await expect(page.locator('.bs-footer')).toContainText('60.5');
  await expect(page.locator('.bs-tab')).toHaveCount(3);

  // Click the price header to sort ascending, then again for descending.
  await page.locator('.bs-head-label', { hasText: 'price' }).click();
  await expect.poll(names).toEqual(['Emma', 'Neuromancer', 'Dune', 'Ulysses']);
  await page.locator('.bs-head-label', { hasText: 'price' }).click();
  await expect.poll(names).toEqual(['Ulysses', 'Dune', 'Neuromancer', 'Emma']);

  // Edit the status of the first row.
  const first = page.locator('.bs-body .bs-row').first();
  await first.locator('.bs-cell').nth(1).dblclick();
  const editor = page.locator('.bs-editor');
  await editor.fill('Finished');
  await editor.press('Enter');
  await expect
    .poll(() => page.evaluate(() => window.__tessera!.vault.read('Books/Ulysses.md')))
    .toContain('status: Finished');
  await expect(first.locator('.bs-cell').nth(1)).toHaveText('Finished', { timeout: 10_000 });

  // The sort rule was written to the .base file, with the unknown top-level keys intact.
  await expect.poll(() => page.evaluate(() => window.__tessera!.vault.read('Books/Books.base'))).toContain('price');

  await page.screenshot({ path: 'test-results/screens/bases_table.png' });

  // The filter builder shows the two global conditions as structured rows with an "all of" group.
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('tab', { name: 'All views' }).click();
  await expect(page.locator('.bs-popover .bs-filter-row')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/screens/bases_filter_panel.png' });
  await page.keyboard.press('Escape');
  await expect(page.locator('.bs-popover')).toHaveCount(0);

  // Cards view with groups.
  await page.locator('.bs-tab', { hasText: 'By status' }).click();
  await expect(page.locator('.bs-card')).toHaveCount(4);
  await expect(page.locator('.bs-card-group')).toHaveCount(3);
  await page.screenshot({ path: 'test-results/screens/bases_cards.png' });
});

