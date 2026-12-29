import type { Page } from '@playwright/test';
import { budgetMs } from '../timingBudget';
import { expect, test } from './harness';
import { boot, exists, seed, showExplorer } from './qa_helpers';

const ROW = 26;
const SHOTS = '.cache/sticky-shots';

const setSetting = (page: Page, group: string, key: string, value: unknown) =>
  page.evaluate(([g, k, v]) => (window.__tessera!.settings.set as (...a: unknown[]) => void)(g, k, v), [group, key, value] as const);

/** Big > Inner > Deep (40 files), then Inner and Big files, then two sibling folders. */
async function seedTree(page: Page): Promise<void> {
  const files: Record<string, string> = {};
  const n = (i: number) => String(i).padStart(2, '0');
  for (let i = 1; i <= 40; i++) files[`Big/Inner/Deep/d${n(i)}.md`] = `d${i}`;
  for (let i = 1; i <= 12; i++) files[`Big/Inner/i${n(i)}.md`] = `i${i}`;
  for (let i = 1; i <= 30; i++) files[`Big/b${n(i)}.md`] = `b${i}`;
  files['Other/o01.md'] = 'o';
  files['Target/t01.md'] = 't';
  await seed(page, files);
}

async function open(page: Page, ...paths: string[]): Promise<void> {
  for (const p of paths) {
    const row = page.locator(`.fx-list .vlist-row .fx-row[data-path="${p}"]`);
    if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
  }
}

/** Scrolls so that the row at `index` sits at the viewport top (before any sticky cover). */
const scrollToRow = (page: Page, index: number, fraction = 0) =>
  page.evaluate(
    async ([i, f]) => {
      const el = document.querySelector<HTMLElement>('.fx-list')!;
      el.scrollTop = 4 + (i + f) * 26;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    },
    [index, fraction] as const,
  );

/** Row index of `path` in the explorer, counting only expanded folders (Big, Inner and Deep open). */
const ORDER = (() => {
  const out: string[] = ['Big', 'Big/Inner', 'Big/Inner/Deep'];
  for (let i = 1; i <= 40; i++) out.push(`Big/Inner/Deep/d${String(i).padStart(2, '0')}.md`);
  for (let i = 1; i <= 12; i++) out.push(`Big/Inner/i${String(i).padStart(2, '0')}.md`);
  for (let i = 1; i <= 30; i++) out.push(`Big/b${String(i).padStart(2, '0')}.md`);
  out.push('Other', 'Target');
  return out;
})();
const idx = (p: string) => ORDER.indexOf(p);

const stickyPaths = (page: Page) => page.locator('[data-testid=fx-sticky] .fx-row').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.path));
const sticky = (page: Page, path: string) => page.locator(`[data-testid=fx-sticky] .fx-row[data-path="${path}"]`);
const listTop = (page: Page) => page.evaluate(() => document.querySelector('.fx-list')!.scrollTop);

test.describe('sticky folders in the file explorer', () => {
  test.beforeEach(async ({ app: page, isMobile }) => {
    test.skip(isMobile, 'desktop explorer interactions');
    await boot(page);
    await seedTree(page);
    await showExplorer(page);
    await open(page, 'Big', 'Big/Inner', 'Big/Inner/Deep');
  });

  test('pins the open folder and its parents with their indentation', async ({ app: page }) => {
    expect(await stickyPaths(page)).toEqual([]);
    await scrollToRow(page, idx('Big/Inner/Deep/d10.md'));
    await expect.poll(() => stickyPaths(page)).toEqual(['Big', 'Big/Inner', 'Big/Inner/Deep']);
    const depths = await page.locator('[data-testid=fx-sticky] .fx-row').evaluateAll((els) => els.map((e) => (e as HTMLElement).style.getPropertyValue('--depth')));
    expect(depths).toEqual(['0', '1', '2']);
    const rects = await page.locator('[data-testid=fx-sticky] .fx-row').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
    expect(rects).toEqual([ROW, ROW, ROW]);
    const list = (await page.locator('.fx-list').boundingBox())!;
    const first = (await sticky(page, 'Big').boundingBox())!;
    expect(first.y).toBeCloseTo(list.y, 0);
    // Rows in the sticky layer are hidden from the accessibility tree; the real rows stay.
    await expect(page.locator('[data-testid=fx-sticky]')).toHaveAttribute('aria-hidden', 'true');
    expect(await page.getByRole('treeitem').count()).toBe(await page.locator('.fx-list .vlist-row .fx-row').count());
    // Scrolling up to the top drops the stack again.
    await scrollToRow(page, 0);
    await expect.poll(() => stickyPaths(page)).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/light-top.png`, clip: (await page.locator('.ws-sidebar-inner').first().boundingBox())! });
  });

  test('pushes a folder out when the next row arrives, without jumping', async ({ app: page }) => {
    // Deep ends at d40; i01 follows it.
    const i01 = idx('Big/Inner/i01.md');
    await scrollToRow(page, i01 - 3);
    await expect.poll(() => stickyPaths(page)).toEqual(['Big', 'Big/Inner', 'Big/Inner/Deep']);
    let prevBottom = Infinity;
    for (let step = 0; step <= ROW; step += 4) {
      await scrollToRow(page, i01 - 3, step / ROW);
      const geo = await page.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>('[data-testid=fx-sticky] .fx-row')].map((e) => e.getBoundingClientRect());
        const real = document.querySelector<HTMLElement>('.fx-list .vlist-row .fx-row[data-path="Big/Inner/i01.md"]')!.getBoundingClientRect();
        return { tops: rows.map((r) => r.top), bottom: rows.length ? rows[rows.length - 1].bottom : 0, realTop: real.top, n: rows.length };
      });
      if (step > 0) expect(geo.bottom).toBeLessThanOrEqual(prevBottom + 0.5);
      if (geo.n && geo.realTop < geo.bottom) expect(geo.bottom).toBeLessThanOrEqual(geo.realTop + 0.5);
      for (let i = 1; i < geo.tops.length; i++) expect(geo.tops[i] - geo.tops[i - 1]).toBeGreaterThanOrEqual(ROW - 0.5);
      prevBottom = geo.bottom;
    }
    await scrollToRow(page, i01 - 3, 0.5);
    await page.screenshot({ path: `${SHOTS}/light-pushout.png`, clip: (await page.locator('.ws-sidebar-inner').first().boundingBox())! });
    // Past the end of Deep only Big and Inner remain.
    await scrollToRow(page, i01);
    await expect.poll(() => stickyPaths(page)).toEqual(['Big', 'Big/Inner']);
  });

  test('collapses from a sticky row and keeps its row on screen', async ({ app: page }) => {
    await scrollToRow(page, idx('Big/Inner/Deep/d20.md'));
    await expect.poll(() => stickyPaths(page)).toEqual(['Big', 'Big/Inner', 'Big/Inner/Deep']);
    await sticky(page, 'Big/Inner').locator('.fx-chevron').click();
    const real = page.locator('.fx-list .vlist-row .fx-row[data-path="Big/Inner"]');
    await expect(real).toHaveAttribute('aria-expanded', 'false');
    await expect(real).toBeVisible();
    const geo = await page.evaluate(() => {
      const r = document.querySelector<HTMLElement>('.fx-list .vlist-row .fx-row[data-path="Big/Inner"]')!.getBoundingClientRect();
      const s = document.querySelector<HTMLElement>('[data-testid=fx-sticky]');
      const cover = s ? s.getBoundingClientRect().bottom : document.querySelector('.fx-list')!.getBoundingClientRect().top;
      return { top: r.top, stickyBottom: cover };
    });
    expect(geo.top).toBeGreaterThanOrEqual(geo.stickyBottom - 0.5);
    expect(geo.top - geo.stickyBottom).toBeLessThanOrEqual(ROW);
    // The row of a sticky folder collapses it too.
    await scrollToRow(page, idx('Big/b10.md') - 3);
    await expect.poll(() => stickyPaths(page)).toEqual(['Big']);
    await sticky(page, 'Big').click();
    await expect(page.locator('.fx-list .vlist-row .fx-row[data-path="Big"]')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.fx-list .vlist-row .fx-row[data-path="Big"]')).toBeVisible();
    await expect.poll(() => stickyPaths(page)).toEqual([]);
  });

  test('wheel over the sticky rows scrolls the list', async ({ app: page }) => {
    await scrollToRow(page, idx('Big/Inner/Deep/d30.md'));
    await expect.poll(() => stickyPaths(page)).toHaveLength(3);
    const before = await listTop(page);
    const box = (await sticky(page, 'Big/Inner').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -ROW * 12);
    await expect.poll(() => listTop(page)).toBeLessThan(before - ROW * 10);
    // Back above Deep, the Deep row returns to its own position.
    await page.mouse.wheel(0, -ROW * 40);
    await expect.poll(() => stickyPaths(page)).toEqual([]);
  });

  test('dropping a file on a sticky folder moves it into that folder', async ({ app: page }) => {
    await scrollToRow(page, idx('Big/Inner/Deep/d10.md'));
    await expect.poll(() => stickyPaths(page)).toHaveLength(3);
    await page.locator('.fx-list .vlist-row .fx-row[data-path="Big/Inner/Deep/d15.md"]').dragTo(sticky(page, 'Big/Inner'));
    await expect.poll(() => exists(page, 'Big/Inner/d15.md')).toBe(true);
    expect(await exists(page, 'Big/Inner/Deep/d15.md')).toBe(false);
  });

  test('context menu and rename work on a sticky row', async ({ app: page }) => {
    await scrollToRow(page, idx('Big/Inner/Deep/d10.md'));
    await expect.poll(() => stickyPaths(page)).toHaveLength(3);
    await sticky(page, 'Big/Inner/Deep').click({ button: 'right' });
    await page.locator('.menu-item', { hasText: /^Rename/ }).click();
    // The input appears in the folder's own row, which the list scrolls into view.
    const input = page.locator('.fx-rename');
    await expect(input).toHaveCount(1);
    await expect(input).toBeFocused();
    await input.fill('Deeper');
    await page.keyboard.press('Enter');
    await expect.poll(() => exists(page, 'Big/Inner/Deeper')).toBe(true);
  });

  test('the setting turns it off', async ({ app: page }) => {
    await scrollToRow(page, idx('Big/Inner/Deep/d10.md'));
    await expect.poll(() => stickyPaths(page)).toHaveLength(3);
    expect(await page.evaluate(() => window.__tessera!.settings.store.files.stickyFolders)).toBe(true);
    await setSetting(page, 'files', 'stickyFolders', false);
    await expect.poll(() => stickyPaths(page)).toEqual([]);
    await setSetting(page, 'files', 'stickyFolders', true);
    await expect.poll(() => stickyPaths(page)).toHaveLength(3);
    // The toggle lives in Settings, Files and links.
    await page.evaluate(() => window.__tessera!.ui.openSettings('files'));
    await expect(page.getByRole('switch', { name: 'Sticky folders in file explorer' }).or(page.getByLabel('Sticky folders in file explorer'))).toBeVisible();
  });

  test('keyboard navigation up does not hide the focused row under the stack', async ({ app: page }) => {
    await page.locator('.fx-list .vlist-row .fx-row[data-path="Big/Inner/Deep/d20.md"]').click();
    await page.locator('.fx-list').focus();
    for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowUp');
    const geo = await page.evaluate(() => {
      const f = document.querySelector<HTMLElement>('.fx-list .vlist-row .fx-row.is-focused')!.getBoundingClientRect();
      const s = document.querySelector<HTMLElement>('[data-testid=fx-sticky]');
      return { top: f.top, cover: s ? s.getBoundingClientRect().bottom : document.querySelector('.fx-list')!.getBoundingClientRect().top };
    });
    expect(geo.top).toBeGreaterThanOrEqual(geo.cover - 0.5);
  });

  for (const [name, setup] of [
    ['light', async (p: Page) => { await setSetting(p, 'appearance', 'theme', 'light'); await setSetting(p, 'appearance', 'themeName', ''); }],
    ['dark', async (p: Page) => { await setSetting(p, 'appearance', 'theme', 'dark'); await setSetting(p, 'appearance', 'themeName', ''); }],
    ['border-light', async (p: Page) => { await setSetting(p, 'appearance', 'theme', 'light'); await setSetting(p, 'appearance', 'themeName', 'builtin:border'); }],
    ['border-dark', async (p: Page) => { await setSetting(p, 'appearance', 'theme', 'dark'); await setSetting(p, 'appearance', 'themeName', 'builtin:border'); }],
  ] as const) {
    test(`stack background is opaque in ${name}`, async ({ app: page }) => {
      await setup(page);
      await page.waitForTimeout(300);
      await scrollToRow(page, idx('Big/Inner/Deep/d10.md'), 0.5);
      await expect.poll(() => stickyPaths(page)).toHaveLength(3);
      await page.waitForTimeout(100);
      const bg = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid=fx-sticky]')!, '::before').backgroundColor);
      expect(bg).not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
      await page.screenshot({ path: `${SHOTS}/${name}-midscroll.png`, clip: (await page.locator('.ws-sidebar-inner').first().boundingBox())! });
    });
  }
});

test.describe('sticky folders on a 10,000-row tree', () => {
  test('scroll handling stays under 2 ms per event', async ({ app: page, isMobile }) => {
    test.skip(isMobile, 'desktop only');
    test.setTimeout(180_000);
    await boot(page);
    await page.evaluate(async () => {
      const app = window.__tessera!;
      // 20 folders x 10 subfolders x 50 notes = 10,000 notes, 220 folders.
      const jobs: Promise<unknown>[] = [];
      for (let a = 0; a < 20; a++) {
        await app.vault.createFolder(`F${String(a).padStart(2, '0')}`);
        for (let b = 0; b < 10; b++) {
          const dir = `F${String(a).padStart(2, '0')}/S${b}`;
          await app.vault.createFolder(dir);
          for (let c = 0; c < 50; c++) jobs.push(app.vault.create(`${dir}/n${String(c).padStart(2, '0')}.md`, 'x'));
          if (jobs.length > 200) await Promise.all(jobs.splice(0));
        }
      }
      await Promise.all(jobs);
    });
    await showExplorer(page);
    await page.locator('.fx-toolbar button[aria-label="Expand all"]').click();
    await expect.poll(() => page.locator('.fx-list .vlist-sizer').evaluate((el) => parseFloat((el as HTMLElement).style.height))).toBeGreaterThan(10_000 * ROW);
    const result = await page.evaluate(async (longMs) => {
      const el = document.querySelector<HTMLElement>('.fx-list')!;
      const costs: number[] = [];
      let t0 = 0;
      // Each scroll event's span from dispatch to the list's frame. Long tasks count only inside these,
      // and only past the budget: a loaded CI runner takes 50 ms for an ordinary frame, which is
      // already the browser's threshold for a long task.
      const spans: [number, number][] = [];
      const longTasks: PerformanceEntry[] = [];
      const po = new PerformanceObserver((l) => longTasks.push(...l.getEntries()));
      po.observe({ entryTypes: ['longtask'] });
      document.addEventListener('scroll', () => { t0 = performance.now(); }, true);
      // Registered after the list's own listener, so its frame callback runs after the list's.
      el.addEventListener('scroll', () => requestAnimationFrame(() => {
        const now = performance.now();
        costs.push(now - t0);
        spans.push([t0, now]);
      }));
      const frames: number[] = [];
      let last = performance.now();
      let stack = 0;
      for (let i = 0; i < 400; i++) {
        el.scrollTop += 29 + (i % 7) * 11;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        frames.push(now - last);
        last = now;
        stack = Math.max(stack, document.querySelectorAll('[data-testid=fx-sticky] .fx-row').length);
      }
      await new Promise((r) => setTimeout(r, 100));
      po.disconnect();
      const long = longTasks.filter((t) => t.duration >= longMs && spans.some(([from, to]) => t.startTime < to && t.startTime + t.duration > from)).length;
      costs.sort((a, b) => a - b);
      frames.sort((a, b) => a - b);
      const mean = costs.reduce((a, b) => a + b, 0) / costs.length;
      return { n: costs.length, mean, p95: costs[Math.floor(costs.length * 0.95)], max: costs[costs.length - 1], frameP95: frames[Math.floor(frames.length * 0.95)], frameMax: frames[frames.length - 1], long, allLong: longTasks.length, stack, top: el.scrollTop };
    }, budgetMs(50));
    console.log('sticky scroll cost (ms)', JSON.stringify(result));
    expect(result.stack).toBeGreaterThanOrEqual(2);
    expect(result.n).toBeGreaterThan(200);
    expect(result.mean).toBeLessThan(budgetMs(2));
    expect(result.p95).toBeLessThan(budgetMs(2));
    expect(result.long).toBe(0);
  });
});
