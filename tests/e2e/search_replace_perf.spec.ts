import { budgetMs } from '../timingBudget';
import type { Page } from '@playwright/test';
import { boot, expect, reveal, test } from './panes_harness';

// Replace at scale. Times are printed for the record; the assertions guard responsiveness: the main
// thread never stalls long while the preview streams in or the replace writes notes. Run outside
// the command sandbox (single-process Chromium distorts the timings).

async function seedMany(page: Page, notes: number, perNote: number[]): Promise<void> {
  await page.evaluate(
    async ([n, per]) => {
      const app = window.__tessera!;
      const filler = 'The tide pool holds a shallow ribbon of clear water near the ledge.';
      for (let b = 0; b < n; b += 200) {
        await Promise.all(
          Array.from({ length: Math.min(200, n - b) }, (_, k) => {
            const i = b + k;
            const hits = per[i % per.length];
            const lines = [`# Survey ${i}`, '', filler];
            for (let h = 0; h < hits; h++) lines.push(`Line ${h}: an otter crossed the pool ${h}.`, filler);
            return app.vault.create(`Scale/${String(Math.floor(i / 500)).padStart(2, '0')}/Survey ${i}.md`, lines.join('\n') + '\n');
          }),
        );
      }
      await app.metadata.ready;
      await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
    },
    [notes, perNote] as const,
  );
}

/** Starts a probe that records the longest gap between 10 ms timer ticks. */
async function probe(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __gap: number; __probe: number };
    w.__gap = 0;
    let last = performance.now();
    w.__probe = window.setInterval(() => {
      const now = performance.now();
      w.__gap = Math.max(w.__gap, now - last - 10);
      last = now;
    }, 10);
  });
  return async () =>
    page.evaluate(() => {
      const w = window as unknown as { __gap: number; __probe: number };
      clearInterval(w.__probe);
      return w.__gap;
    });
}

async function openReplace(page: Page, query: string, replacement: string) {
  await reveal(page, 'search');
  await page.evaluate(() => window.__tessera!.commands.execute('global-search:replace'));
  await page.locator('.sr-input-field').first().fill(query);
  await page.locator('[data-testid=replace-input]').fill(replacement);
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
}

test.describe('replace at scale', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('replaces 5,000 matches across 2,000 notes in batches with progress', async ({ app: page }) => {
    test.setTimeout(600_000);
    await page.setViewportSize({ width: 1300, height: 860 });
    await boot(page);
    // 2, 3, 2, 3 ... matches per note: 5,000 in 2,000 notes.
    await seedMany(page, 2000, [2, 3]);
    const t0 = Date.now();
    await openReplace(page, 'otter path:Scale', 'seal');
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('5,000 matches in 2,000 notes', { timeout: 120_000 });
    await expect(page.locator('[data-testid=replace-all]')).toBeEnabled({ timeout: 60_000 });
    const previewMs = Date.now() - t0;
    await page.locator('[data-testid=replace-all]').click();
    await expect(page.locator('.modal-dialog')).toContainText('Replace 5,000 matches in 2,000 notes?');
    const stop = await probe(page);
    const t1 = Date.now();
    await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
    await expect(page.locator('.rp-progress')).toBeVisible();
    await expect(page.locator('[data-testid=replace-banner]')).toContainText('Replaced 5,000 matches in 2,000 notes', { timeout: 300_000 });
    const replaceMs = Date.now() - t1;
    const gap = await stop();
    console.log(`REPLACE_PERF preview ${previewMs} ms, replace ${replaceMs} ms, longest main-thread stall ${Math.round(gap)} ms`);
    expect(await page.evaluate(() => window.__tessera!.vault.read('Scale/00/Survey 1.md'))).toContain('an seal crossed the pool 2.');
    expect(gap).toBeLessThan(budgetMs(250));
  });

  test('lists 50,000 matches in 10,000 notes, stays responsive and cancels between notes', async ({ app: page }) => {
    test.setTimeout(900_000);
    await page.setViewportSize({ width: 1300, height: 860 });
    await boot(page);
    await seedMany(page, 10_000, [5]);
    const stop = await probe(page);
    const t0 = Date.now();
    await openReplace(page, 'otter path:Scale', 'seal');
    await expect(page.locator('[data-testid=replace-summary]')).toHaveText('50,000 matches in 10,000 notes', { timeout: 300_000 });
    const listMs = Date.now() - t0;
    // Editing the replacement disarms the preview without reading the vault.
    const typeStart = Date.now();
    await page.locator('[data-testid=replace-input]').pressSequentially('-x', { delay: 30 });
    const typeMs = Date.now() - typeStart;
    await expect(page.getByTestId('replace-summary')).toHaveCount(0);
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByTestId('replace-summary')).toHaveText('50,000 matches in 10,000 notes', { timeout: 300_000 });
    await page.locator('.rp-list').hover();
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 4000);
    expect(await page.locator('.rp-match').count()).toBeLessThan(200);
    // A completed per-match replace clears the armed state too.
    const list = page.locator('.rp-list');
    await page.waitForTimeout(500);
    // Rendered rows include overscan outside the viewport, so pick one that is in view.
    const top = await list.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const row = [...el.querySelectorAll('.rp-match')].find((r) => {
        const b = r.getBoundingClientRect();
        return b.top > box.top + 100 && b.bottom < box.bottom - 100;
      })!;
      row.setAttribute('data-perf-target', '');
      return el.scrollTop;
    });
    const target = page.locator('[data-perf-target]');
    await target.hover();
    expect(top).toBeGreaterThan(10_000);
    await target.locator('[data-testid=replace-match]').click();
    await expect(page.getByTestId('replace-input')).toHaveValue('');
    await expect(page.getByTestId('replace-summary')).toHaveCount(0);
    const gap = await stop();
    console.log(`REPLACE_SCALE list ${listMs} ms, two keystrokes ${typeMs} ms, longest stall ${Math.round(gap)} ms`);
    expect(gap).toBeLessThan(budgetMs(250));

    await page.getByTestId('replace-input').fill('seal-x');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByTestId('replace-summary')).toHaveText('49,999 matches in 10,000 notes', { timeout: 300_000 });
    await page.locator('[data-testid=replace-all]').click();
    await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
    await expect(page.locator('.rp-progress')).toBeVisible();
    await expect.poll(() => page.locator('.rp-progress').getAttribute('aria-valuenow').then(Number), { timeout: 60_000 }).toBeGreaterThan(16);
    await page.locator('[data-testid=replace-cancel]').click();
    await expect(page.locator('[data-testid=replace-banner]')).toContainText('Stopped after', { timeout: 60_000 });
    const text = (await page.locator('[data-testid=replace-banner]').textContent())!;
    const done = Number(/Stopped after ([\d,]+) notes/.exec(text)![1].replace(/,/g, ''));
    expect(done).toBeLessThan(10_000);
    // Every note is either fully replaced or untouched.
    const counts = await page.evaluate(async () => {
      const app = window.__tessera!;
      let full = 0;
      let none = 0;
      let partial = 0;
      let one = 0;
      for (const f of app.vault.markdownFiles().filter((x) => x.path.startsWith('Scale/'))) {
        const t = await app.vault.read(f.path);
        const seals = (t.match(/seal-x/g) ?? []).length;
        if (seals === 5) full++;
        else if (seals === 0) none++;
        // The note whose one match was replaced on its own before the run.
        else if (seals === 1) one++;
        else partial++;
      }
      return { full, none, partial, one };
    });
    expect(counts.partial).toBe(0);
    expect(counts.one).toBeLessThanOrEqual(1);
    expect(counts.full).toBe(done);
    console.log(`REPLACE_CANCEL stopped after ${done} notes`);
  });
});
