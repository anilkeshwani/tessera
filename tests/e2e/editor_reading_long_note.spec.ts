import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';
import { longListNote, longNote } from './fixtures/wp2/long_note';
import { budgetMs } from '../timingBudget';

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

interface OpenTiming {
  first: number;
  settled: number;
  sections: number;
  /** Sections with content when the DOM went quiet. */
  rendered: number;
}

/** Opens `path` in reading view; returns ms to the first rendered heading and to 300 ms of DOM quiet. */
async function timeReadingOpen(page: Page, path: string, selector = 'h2'): Promise<OpenTiming> {
  // Start from a note without the selector, so the previous note cannot count as first content.
  await page.evaluate(async () => {
    const t = window.__tessera!;
    if (!t.vault.exists('perf/blank.md')) await t.vault.create('perf/blank.md', 'Blank.');
    await t.workspace.openFile('perf/blank.md', { state: { mode: 'reading' } });
  });
  await page.waitForSelector('.md-view[data-mode="reading"] .md-rendered p');
  await page.waitForTimeout(300);
  return page.evaluate(async ([p, sel]) => {
    const t0 = performance.now();
    let first = -1;
    let last = t0;
    const mo = new MutationObserver(() => (last = performance.now()));
    mo.observe(document.body, { childList: true, subtree: true });
    void window.__tessera!.workspace.openFile(p, { state: { mode: 'reading' } });
    await new Promise<void>((resolve) => {
      const tick = () => {
        const now = performance.now();
        if (first < 0 && document.querySelector(`.md-view[data-mode="reading"] .md-rendered ${sel}`)) first = now - t0;
        if (first >= 0 && now - last > 300) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    mo.disconnect();
    const all = document.querySelectorAll('.md-view[data-mode="reading"] .md-section');
    const rendered = document.querySelectorAll('.md-view[data-mode="reading"] .md-section:not(.is-pending)');
    return { first, settled: last - t0, sections: all.length, rendered: rendered.length };
  }, [path, selector] as const);
}

test('a 26,000-line note opens in reading view within budget', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop measurement');
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  const text = longNote(26_000);
  await page.evaluate((t) => window.__tessera!.vault.create('perf/long-a.md', t), text);
  await page.evaluate((t) => window.__tessera!.vault.create('perf/long-b.md', t), text);
  // Warm the renderer chunk and highlighter on one copy, then time a fresh open of the other.
  await timeReadingOpen(page, 'perf/long-a.md');
  const t = await timeReadingOpen(page, 'perf/long-b.md');
  console.log(`long note reading open: first ${t.first.toFixed(0)} ms, settled ${t.settled.toFixed(0)} ms, ${t.rendered} of ${t.sections} sections rendered`);
  expect(t.first).toBeLessThan(budgetMs(400));
  expect(t.settled).toBeLessThan(budgetMs(800));
  expect(t.rendered).toBeLessThan(600);

  // A re-render after an outside edit keeps the passage at the top of the view.
  const scroller = page.locator('.md-view[data-mode="reading"] .md-reading-scroll');
  await scroller.evaluate((el) => (el.scrollTop = 200_000));
  await page.waitForTimeout(400);
  const topLine = () => page.evaluate(() => {
    const sc = document.querySelector('.md-view[data-mode="reading"] .md-reading-scroll')!;
    const top = sc.getBoundingClientRect().top;
    for (const s of sc.querySelectorAll<HTMLElement>('.md-rendered > .md-section')) {
      const r = s.getBoundingClientRect();
      if (r.bottom > top + 1 && r.height > 0) return Number(s.dataset.lineStart);
    }
    return -1;
  });
  const before = await topLine();
  expect(before).toBeGreaterThan(1000);
  await page.evaluate((t) => window.__tessera!.vault.modify('perf/long-b.md', t + '\nAppended line.\n'), text);
  await page.waitForTimeout(1200);
  expect(Math.abs((await topLine()) - before)).toBeLessThan(40);

  // Anchor navigation to a far heading still lands on it.
  await page.evaluate(() => window.__tessera!.workspace.openFile('perf/long-b.md', { state: { mode: 'reading', subpath: '#Section 900: signal notes' } }));
  const heading = page.locator('.md-view[data-mode="reading"] h2', { hasText: 'Section 900: signal notes' });
  await expect(heading).toBeInViewport({ timeout: 5_000 });
});

test('a note that is one long list opens in reading view within budget', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop measurement');
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  const text = longListNote(4_000);
  await page.evaluate((t) => window.__tessera!.vault.create('perf/list-a.md', t), text);
  await page.evaluate((t) => window.__tessera!.vault.create('perf/list-b.md', t), text);
  await timeReadingOpen(page, 'perf/list-a.md', 'li');
  const t = await timeReadingOpen(page, 'perf/list-b.md', 'li');
  console.log(`long list reading open: first ${t.first.toFixed(0)} ms, settled ${t.settled.toFixed(0)} ms, ${t.rendered} of ${t.sections} sections rendered`);
  expect(t.first).toBeLessThan(budgetMs(400));
  expect(t.sections).toBeGreaterThan(20);
  // The split list still numbers and nests as one list.
  await expect(page.locator('.md-view[data-mode="reading"] li', { hasText: 'Item 1: a point' }).first()).toBeVisible();
});
