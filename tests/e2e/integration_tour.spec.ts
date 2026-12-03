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
  const problems: string[] = [];
  page.on('console', (m) => {
    // The Playwright config blocks service workers; that warning is the harness, not the app.
    if ((m.type() === 'error' || m.type() === 'warning') && !/blocked by Playwright/.test(m.text())) problems.push(`${m.type()}: ${m.text()}`);
  });
  await page.exposeFunction('__tourRejection', (msg: string) => problems.push(`unhandled rejection: ${msg}`));
  await page.addInitScript(() =>
    window.addEventListener('unhandledrejection', (e) => (window as any).__tourRejection(String((e.reason as Error)?.stack ?? e.reason))),
  );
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
  // Math and diagrams load from lazy chunks (assets/lazy/), and Mermaid shares the app's KaTeX.
  await open(page, find(/Tables and math/), { mode: 'reading' });
  await expect(page.locator('.katex').first()).toBeAttached({ timeout: 15_000 });
  await open(page, find(/Diagrams and footnotes/), { mode: 'reading' });
  await expect(page.locator('.md-mermaid.is-rendered svg').first()).toBeAttached({ timeout: 15_000 });
  await expect(page.locator('.md-mermaid.is-error')).toHaveCount(0);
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
  const graphBox = await page.locator('.gr-view .gr-canvas').first().boundingBox();
  expect(graphBox!.width, 'graph canvas width').toBeGreaterThan(200);
  expect(graphBox!.height, 'graph canvas height').toBeGreaterThan(200);
  // An escaped "\#" or "\|" must never end up in a link name (a phantom "Note\" node in the graph).
  const badNames: string[] = await page.evaluate(() => {
    const out: string[] = [];
    for (const m of window.__tessera!.metadata.unresolvedLinks.values()) for (const name of m.keys()) if (name.endsWith('\\')) out.push(name);
    return out;
  });
  expect(badNames).toEqual([]);

  const ids: string[] = await page.evaluate(() => window.__tessera!.commands.list().map((c) => c.id));
  for (const id of ['editor:toggle-bold', 'daily-notes:open-today', 'templates:insert', 'canvas:new', 'bases:new', 'graph:open', 'switcher:open', 'command-palette:open']) {
    expect(ids, `command ${id}`).toContain(id);
  }
  const results = await page.evaluate(() => window.__tessera!.search.search('tessera'));
  expect(results.length).toBeGreaterThan(0);
  const backlinks = await page.evaluate((p) => window.__tessera!.metadata.backlinks(p).length, find(/Start here/i) ?? notes[1]);
  expect(backlinks).toBeGreaterThanOrEqual(0);
  await page.waitForTimeout(500);
  expect(problems, 'console errors, warnings and unhandled rejections').toEqual([]);
});
