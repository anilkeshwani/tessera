import type { Page } from '@playwright/test';
import { budgetMs } from '../timingBudget';
import { expect, test } from './harness';
import { addImage, boot, openFile, read, seed, seedProjects } from './databases_helpers';

// Database views end to end: filter and sort pills, grouping, calculations, side peek, gallery,
// board, embeds and a 10,000-row scroll.

const rows = (page: Page) => page.locator('.db-tbody .db-tr:not(.db-group-tr)');
const names = (page: Page) => rows(page).locator('.bs-filename').allTextContents();

async function setup(page: Page) {
  test.skip(test.info().project.name === 'mobile', 'Desktop grid editing and drag-and-drop coverage; database_ui_defects.spec.ts covers mobile view navigation.');
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await addImage(page, 'Tracker/garden.png');
  await seedProjects(page);
  await openFile(page, 'Tracker/Tracker.base');
  await expect(rows(page)).toHaveCount(7, { timeout: 20_000 });
}

test.describe('database views', () => {
  test.beforeEach(async ({ app: page }) => setup(page));

  test('filter pills add, edit, report errors and remove conditions', async ({ app: page }) => {
    await page.locator('.db-tool[aria-label="Filter"]').click();
    await page.locator('.db-prop-picker .db-pop-item', { hasText: 'impact' }).first().click();
    const value = page.locator('.db-filter-pop input[aria-label="Value"]');
    await value.fill('High');
    await value.press('Enter');
    await expect(rows(page)).toHaveCount(2);
    await page.keyboard.press('Escape');
    const pill = page.locator('.db-pill', { hasText: 'impact' });
    await expect(pill).toContainText('High');
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).toMatch(/impact/);

    // Switch the condition to an invalid expression: the pill and the editor say what is wrong, and the rows stay.
    await pill.click();
    await page.locator('.db-filter-pop [aria-label="Edit as expression"]').click();
    const expr = page.locator('.db-filter-pop input[aria-label="Filter expression"]');
    await expr.fill('effort >');
    await expr.press('Enter');
    await expect(page.locator('.db-filter-pop .db-inline-error')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.db-pill.is-error')).toHaveCount(1);
    await expect(page.locator('.db-pill-error')).not.toBeEmpty();

    // Fix it, then remove it.
    await page.locator('.db-pill.is-error').click();
    await expr.fill('effort > 4');
    await expr.press('Enter');
    await expect(rows(page)).toHaveCount(4);
    await page.locator('.db-filter-pop [aria-label="Remove filter"]').click();
    await expect(rows(page)).toHaveCount(7);
    await expect(page.locator('.db-pill', { hasText: 'effort' })).toHaveCount(0);
  });

  test('sort pills follow header sorts and can be removed', async ({ app: page }) => {
    await page.locator('.db-th[data-col="effort"] .db-th-btn').click();
    await page.locator('.db-header-menu .db-pop-item', { hasText: 'Sort descending' }).click();
    await expect.poll(() => names(page)).toEqual(['Tool library', 'Rooftop garden', 'Library kiosk', 'Mural', 'Bike repair day', 'Newsletter', 'Seed swap']);
    const pill = page.locator('.db-pill.is-sort');
    await expect(pill).toContainText('effort');
    await expect(page.locator('.db-th[data-col="effort"]')).toHaveAttribute('aria-sort', 'descending');

    // The sort panel flips the direction.
    await page.locator('.db-tool[aria-label="Sort"]').click();
    await page.locator('.db-sort-pop select[aria-label="Direction"]').selectOption('ASC');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await names(page))[0]).toBe('Seed swap');
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).toMatch(/sort:\n\s+- property: effort\n\s+direction: ASC/);

    await pill.locator('[aria-label="Remove sort"]').click();
    await expect(pill).toHaveCount(0);
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).not.toMatch(/property: effort/);
  });

  test('grouping shows counts and per-group calculations, and groups collapse', async ({ app: page }) => {
    await page.locator('.db-th[data-col="status"] .db-th-btn').click();
    await page.locator('.db-header-menu .db-pop-item', { hasText: 'Group by' }).click();
    const groups = page.locator('.db-group-tr');
    await expect(groups).toHaveCount(4);
    await expect(groups.first()).toContainText('Blocked');
    await expect(groups.first().locator('.db-group-count')).toHaveText('1');
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).toMatch(/groupBy:\n\s+property: status/);

    // Sum of effort per group, from the view's calculation.
    const planned = groups.filter({ hasText: 'Planned' });
    await expect(planned).toContainText('18');

    await planned.locator('.db-group-toggle').click();
    await expect(rows(page)).toHaveCount(5);
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).toMatch(/collapsed:\n\s+- Planned/);
    await planned.locator('.db-group-toggle').click();
    await expect(rows(page)).toHaveCount(7);
  });

  test('footer calculations write the view summaries', async ({ app: page }) => {
    const effort = page.locator('.db-calc[aria-label="Calculate effort"]');
    await expect(effort).toContainText('37.5');
    await effort.click();
    await page.locator('.menu-item', { hasText: /^Average$/ }).click();
    await expect(effort).toContainText('5.36');
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).toMatch(/effort: Average/);

    // A custom calculation adds its formula to the top-level summaries map once.
    const status = page.locator('.db-calc[aria-label="Calculate status"]');
    await status.click();
    await page.locator('.menu-item', { hasText: /^Count all$/ }).click();
    await expect(status).toContainText('7');
    await expect.poll(() => read(page, 'Tracker/Tracker.base')).toMatch(/status: Count/);
    expect(await read(page, 'Tracker/Tracker.base')).toMatch(/^summaries:\n(\s+.+\n)*\s+Count: values\.length/m);

    await status.click();
    await page.locator('.menu-item', { hasText: /^None$/ }).click();
    await expect(status.locator('.db-calc-hint')).toBeVisible();
  });

  test('the side peek shows properties and the note, edits in place and opens as a page', async ({ app: page }) => {
    await rows(page).filter({ hasText: 'Rooftop garden' }).locator('.bs-filename').click();
    const peek = page.locator('.db-peek');
    await expect(peek).toBeVisible();
    await expect(peek.locator('.db-peek-breadcrumb')).toHaveText('Tracker/Rooftop garden.md');
    await expect(peek.locator('.db-peek-title')).toHaveCount(0);
    await expect(peek.locator('.db-peek-body')).toContainText('Raised beds and a rain barrel.');
    await expect(peek.locator('.db-peek-prop', { hasText: 'status' })).toContainText('In progress');

    await peek.locator('.db-peek-value[aria-label="Edit effort"]').click();
    await page.locator('.db-peek .bs-editor').fill('9');
    await page.locator('.db-peek .bs-editor').press('Enter');
    await expect.poll(() => read(page, 'Tracker/Rooftop garden.md')).toContain('effort: 9');

    await page.keyboard.press('Escape');
    await expect(peek).toHaveCount(0);
    // The docked peek narrows the table, so the effort column is in view again only once it closes.
    await expect(page.locator('.db-tr[data-path="Tracker/Rooftop garden.md"] .db-td[data-col="effort"]')).toHaveText('9');

    // Cmd or Ctrl on the name opens the note in a new tab instead.
    await rows(page).filter({ hasText: 'Mural' }).locator('.bs-filename').click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(() => page.evaluate(() => {
      const f = window.__tessera!.workspace.activeFile() as unknown;
      return typeof f === 'string' ? f : (f as { path?: string } | null)?.path;
    })).toBe('Tracker/Mural.md');
    await expect(page.locator('.db-peek')).toHaveCount(0);
  });

  test('the gallery shows a lazy cover from the first local image and adds pages', async ({ app: page }) => {
    await page.locator('.db-tab', { hasText: 'Gallery' }).click();
    const cards = page.locator('.db-card:not(.db-card-new)');
    await expect(cards).toHaveCount(7);
    const img = cards.filter({ hasText: 'Rooftop garden' }).locator('img.db-card-img');
    await expect(img).toHaveAttribute('loading', 'lazy');
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(320);
    await expect(page.locator('img.db-card-img')).toHaveCount(1);

    const mdCount = () => page.evaluate(() => window.__tessera!.vault.files().filter((f) => f.path.startsWith('Tracker/') && f.path.endsWith('.md')).length);
    const before = await mdCount();
    await page.locator('.db-card-new').click();
    await expect(cards).toHaveCount(8);
    expect(await mdCount()).toBe(before + 1);
  });

  test('the board moves a card between lanes by writing the group property', async ({ app: page }) => {
    await page.locator('.db-tab', { hasText: 'Board' }).click();
    const lane = (label: string) => page.locator('.db-lane', { has: page.locator('.db-lane-head', { hasText: label }) });
    await expect(lane('Planned').locator('.db-card')).toHaveCount(2);
    await lane('Planned').locator('.db-card', { hasText: 'Tool library' }).dragTo(lane('Done').locator('.db-lane-body'));
    await expect.poll(() => read(page, 'Tracker/Tool library.md')).toContain('status: Done');
    await expect(lane('Done').locator('.db-card')).toHaveCount(3);
    await expect(lane('Planned').locator('.db-card')).toHaveCount(1);
  });

  test('the title renames the database file and the view follows it', async ({ app: page }) => {
    const title = page.locator('input[aria-label="Database name"]');
    await expect(title).toHaveValue('Tracker');
    await title.fill('Projects tracker');
    await title.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.vault.exists('Tracker/Projects tracker.base'))).toBe(true);
    expect(await page.evaluate(() => window.__tessera!.vault.exists('Tracker/Tracker.base'))).toBe(false);
    // The open view keeps working against the renamed file.
    await page.locator('.db-th[data-col="effort"] .db-th-btn').click();
    await page.locator('.db-header-menu .db-pop-item', { hasText: 'Sort ascending' }).click();
    await expect.poll(() => read(page, 'Tracker/Projects tracker.base')).toMatch(/property: effort/);
  });

  test('the New page row creates a note that matches the view filters', async ({ app: page }) => {
    await seed(page, {
      'Tracker/Planned.base': 'filters:\n  and:\n    - file.inFolder("Tracker")\n    - file.ext == "md"\nviews:\n  - type: table\n    name: Planned\n    filters:\n      and:\n        - status == "Planned"\n    order:\n      - file.name\n      - status\n',
    });
    await openFile(page, 'Tracker/Planned.base');
    await expect(rows(page)).toHaveCount(2, { timeout: 20_000 });
    const before = await page.evaluate(() => window.__tessera!.vault.files().map((f) => f.path));
    await page.locator('.db-new-row-btn').click();
    await expect(rows(page)).toHaveCount(3);
    const created = await page.evaluate((old) => window.__tessera!.vault.files().map((f) => f.path).filter((p) => !old.includes(p)), before);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatch(/^Tracker\/.+\.md$/);
    expect(await read(page, created[0])).toMatch(/^status: Planned$/m);
  });

  test('embeds render the same views in a compact frame', async ({ app: page }) => {
    await seed(page, { 'Notes/Embedded.md': '# Review\n\n![[Tracker.base]]\n\n![[Tracker.base#List]]\n' });
    for (const mode of ['reading', 'live'] as const) {
      await page.evaluate((m) => window.__tessera!.workspace.openFile('Notes/Embedded.md', { state: { mode: m } }), mode);
      const embeds = page.locator('.md-embed-base:visible');
      await expect(embeds).toHaveCount(2, { timeout: 15_000 });
      await expect(embeds.nth(0).locator('.db-root.is-embed')).toBeVisible();
      await expect(embeds.nth(0).locator('.db-tbody .db-tr')).toHaveCount(7);
      await expect(embeds.nth(1).locator('.db-list-row')).toHaveCount(7);
      const h = (await embeds.nth(0).boundingBox())!.height;
      expect(h).toBeLessThan(620);
    }
  });
});

test('a 10,000-row table scrolls within the frame budget', async ({ app: page }) => {
  test.skip(test.info().project.name === 'mobile', 'This benchmark measures the desktop table at a fixed 1440 px viewport.');
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    const statuses = ['Planned', 'In progress', 'Done', 'Blocked'];
    const make = (i: number) =>
      app.vault.create(
        `Big/Row ${String(i).padStart(5, '0')}.md`,
        `---\nstatus: ${statuses[i % 4]}\nscore: ${(i * 37) % 1000}\ndue: 2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}\ndone: ${i % 3 === 0}\ntags:\n  - t${i % 20}\n---\nRow ${i}\n`,
      );
    for (let i = 0; i < 10_000; i += 250) await Promise.all(Array.from({ length: 250 }, (_, j) => make(i + j)));
    await app.vault.create(
      'Big/Big.base',
      'filters:\n  and:\n    - file.inFolder("Big")\n    - file.ext == "md"\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n      - status\n      - score\n      - due\n      - done\n      - tags\n    summaries:\n      score: Sum\n',
    );
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  });
  await openFile(page, 'Big/Big.base');
  // 10,000 rows of 36px make the scroll height.
  await expect.poll(() => page.evaluate(() => document.querySelector('.db-scroll')?.scrollHeight ?? 0), { timeout: 60_000 }).toBeGreaterThan(350_000);

  // Rendered rows stay a small window of the 10,000.
  expect(await page.locator('.db-tbody .db-tr').count()).toBeLessThan(80);

  const gaps = await page.evaluate(async () => {
    const el = document.querySelector<HTMLElement>('.db-scroll')!;
    const out: number[] = [];
    let last = performance.now();
    for (let i = 0; i < 120; i++) {
      el.scrollTop += 900;
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      out.push(now - last);
      last = now;
    }
    return out.sort((a, b) => a - b);
  });
  const p95 = gaps[Math.floor(gaps.length * 0.95)];
  console.log(`database 10k scroll: median ${gaps[gaps.length >> 1].toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`);
  expect(p95).toBeLessThan(budgetMs(34));
  await expect(page.locator('.db-tbody .db-tr').last()).toBeVisible();
});
