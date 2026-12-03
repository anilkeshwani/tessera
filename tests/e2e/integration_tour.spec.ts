import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

const DIR = 'test-results/tour';

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

async function open(page: Page, path: string, state?: Record<string, unknown>): Promise<void> {
  await page.evaluate(([p, s]) => window.__tessera!.workspace.openFile(p as string, { state: s as Record<string, unknown> }), [path, state ?? null] as const);
  await page.waitForTimeout(900);
}

// Walks the demo vault through every major view and saves screenshots for visual review.
test('tour of the demo vault', async ({ app: page }, info) => {
  test.setTimeout(120_000);
  const tag = info.project.name;
  await boot(page);
  const files: string[] = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path));
  const find = (re: RegExp) => files.find((f) => re.test(f))!;
  const notes = files.filter((f) => f.endsWith('.md'));
  expect(notes.length).toBeGreaterThan(15);

  const md = find(/Markdown|Formatting|Syntax/i) ?? notes[0];
  await open(page, md);
  await page.screenshot({ path: `${DIR}/${tag}-live.png` });
  await open(page, md, { mode: 'reading' });
  await page.screenshot({ path: `${DIR}/${tag}-reading.png`, fullPage: false });
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'dark'));
  await open(page, find(/Start here/i) ?? notes[1], { mode: 'live' });
  await page.screenshot({ path: `${DIR}/${tag}-start-dark.png` });

  await open(page, find(/\.canvas$/));
  await page.screenshot({ path: `${DIR}/${tag}-canvas.png` });
  await open(page, find(/\.base$/));
  await page.screenshot({ path: `${DIR}/${tag}-base.png` });
  await page.evaluate(() => window.__tessera!.commands.execute('graph:open'));
  await page.waitForTimeout(2500);
  await page.screenshot({ path: `${DIR}/${tag}-graph.png` });

  const ids: string[] = await page.evaluate(() => window.__tessera!.commands.list().map((c) => c.id));
  for (const id of ['editor:toggle-bold', 'daily-notes:open-today', 'templates:insert', 'canvas:new', 'bases:new', 'graph:open', 'switcher:open', 'command-palette:open']) {
    expect(ids, `command ${id}`).toContain(id);
  }
  const results = await page.evaluate(() => window.__tessera!.search.search('tessera'));
  expect(results.length).toBeGreaterThan(0);
  const backlinks = await page.evaluate((p) => window.__tessera!.metadata.backlinks(p).length, find(/Start here/i) ?? notes[1]);
  expect(backlinks).toBeGreaterThanOrEqual(0);
});
