import { test as base, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildEditorFixture } from './fixtures/editor/build';
import { budgetMs } from '../timingBudget';

const ORIGIN = 'http://localhost:4173';
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.woff': 'font/woff' };
let outDir = '';

const test = base.extend<{ fixturePage: Page }>({
  fixturePage: async ({ context, page }, use) => {
    await context.route(/^https?:\/\/(?!localhost:4173\/)/, (route) => route.abort());
    await context.route(`${ORIGIN}/**`, async (route) => {
      let file = decodeURIComponent(new URL(route.request().url()).pathname);
      if (file === '/' || !extname(file)) file = '/index.html';
      try {
        await route.fulfill({ body: await readFile(join(outDir, file)), contentType: TYPES[extname(file)] ?? 'application/octet-stream' });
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

test.beforeAll(async ({}, info) => {
  test.setTimeout(120_000);
  outDir = process.env.TESSERA_EDITOR_FIXTURE_DIST ?? await buildEditorFixture(join(tmpdir(), 'tessera-editor-e2e', `fixture-${info.workerIndex}`));
});

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(`${ORIGIN}/?${query}`);
  await page.waitForFunction(() => window.fixture?.ready);
  await page.waitForSelector('.cm-content', { state: 'attached' });
  await page.waitForTimeout(600);
}

/** Screenshots for visual review; kept outside test-results, which every run clears. */
const shots = process.env.TESSERA_EDITOR_SCREENSHOTS ?? join(tmpdir(), 'tessera-editor-e2e', 'shots');

test('live preview renders and hides markup', async ({ fixturePage: page }, info) => {
  await open(page);
  await expect(page.locator('.cm-content .lp-inline-title')).toHaveText('Welcome');
  await expect(page.locator('.lp-table-widget')).toHaveCount(1);
  await expect(page.locator('.lp-callout .callout')).toHaveCount(1);
  await expect(page.locator('.lp-task-checkbox')).toHaveCount(2);
  await expect(page.locator('.cm-content')).not.toContainText('**plain Markdown**');
  await page.screenshot({ path: join(shots, `live-light-${info.project.name}.png`), fullPage: false });
});

test('live preview dark theme', async ({ fixturePage: page }, info) => {
  await open(page, 'theme=dark');
  await page.screenshot({ path: join(shots, `live-dark-${info.project.name}.png`) });
  await page.locator('.cm-scroller').evaluate((el) => (el.scrollTop = 700));
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(shots, `live-dark-lower-${info.project.name}.png`) });
});

test('reading view', async ({ fixturePage: page }, info) => {
  await open(page, 'mode=reading');
  await expect(page.locator('.md-reading h1').first()).toBeVisible();
  await page.screenshot({ path: join(shots, `reading-light-${info.project.name}.png`) });
  await open(page, 'mode=reading&theme=dark');
  await page.screenshot({ path: join(shots, `reading-dark-${info.project.name}.png`) });
});

test('source mode', async ({ fixturePage: page }, info) => {
  await open(page, 'mode=source');
  await expect(page.locator('.cm-content')).toContainText('**plain Markdown**');
  await page.screenshot({ path: join(shots, `source-light-${info.project.name}.png`) });
});

// Emulated Android keyboards do not deliver Enter and End the way real ones do, so typing tests run on desktop.
test('typing, lists and autosave', async ({ fixturePage: page }, info) => {
  test.skip(info.project.name === 'mobile', 'keyboard emulation');
  await open(page, 'file=Projects/Alpha.md');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('\n- first');
  await page.keyboard.press('Enter');
  await page.keyboard.type('second');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('after');
  await expect.poll(() => page.evaluate(() => window.fixture.app.vault.read('Projects/Alpha.md')), { timeout: 4000 }).toContain('- first\n- second\nafter');
});

test('task checkbox toggles the source', async ({ fixturePage: page }) => {
  await open(page);
  await page.locator('.lp-task-checkbox').first().click();
  const text = await page.evaluate(() => window.fixture.app.workspace.activeEditor()!.getValue());
  expect(text).toContain('- [x] Order the blue tiles');
});

test('table cell editing writes Markdown', async ({ fixturePage: page }, info) => {
  test.skip(info.project.name === 'mobile', 'keyboard emulation');
  await open(page);
  const cell = page.locator('.lp-table-widget .lp-cell[data-row="0"][data-col="0"]');
  await cell.scrollIntoViewIfNeeded();
  await cell.click();
  await page.keyboard.press('End');
  await page.keyboard.type('agon');
  await page.keyboard.press('Tab');
  await page.keyboard.type('X');
  const text = await page.evaluate(() => window.fixture.app.workspace.activeEditor()!.getValue());
  expect(text).toMatch(/\| Hexagon \|\s+X\s+\|/);
});

test('mobile toolbar', async ({ fixturePage: page }, info) => {
  await open(page, 'mobile=1');
  await page.locator('.cm-content').click();
  await expect(page.locator('.mt-toolbar')).toBeVisible();
  await page.screenshot({ path: join(shots, `mobile-${info.project.name}.png`) });
});

test('typing latency in a 10,000-line note', async ({ fixturePage: page }) => {
  test.setTimeout(60_000);
  await open(page, 'file=Big.md&big=10000');
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  const ms = await page.evaluate(async () => {
    const view = window.fixture.app.workspace.activeEditor()!.cm;
    const times: number[] = [];
    for (let i = 0; i < 60; i++) {
      const t0 = performance.now();
      view.dispatch(view.state.replaceSelection(i % 10 === 9 ? ' ' : 'x'), { userEvent: 'input.type' });
      (view as unknown as { measure(): void }).measure();
      (view as unknown as { observer: { flush(): void } }).observer?.flush?.();
      void view.dom.offsetHeight;
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    return { median: times[30], p90: times[54], max: times[59] };
  });
  console.log('typing latency (ms)', JSON.stringify(ms));
  expect(ms.median).toBeLessThan(budgetMs(8));
});

test('opening a 1 MB note stays responsive', async ({ fixturePage: page }, info) => {
  test.skip(info.project.name === 'mobile', 'desktop measurement');
  test.setTimeout(60_000);
  const t0 = Date.now();
  await open(page, 'file=Big.md&big=20000');
  const size = await page.evaluate(() => window.fixture.app.workspace.activeEditor()!.getValue().length);
  const frame = await page.evaluate(() => new Promise<number>((r) => { const t = performance.now(); requestAnimationFrame(() => r(performance.now() - t)); }));
  console.log(`opened ${(size / 1e6).toFixed(2)} MB in ${Date.now() - t0} ms (includes 600 ms settle), next frame ${frame.toFixed(1)} ms`);
  expect(size).toBeGreaterThan(1_000_000);
  expect(frame).toBeLessThan(budgetMs(100));
});
