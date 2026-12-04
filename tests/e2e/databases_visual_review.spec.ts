import { expect, test } from './harness';
import { addImage, boot, openFile, seed, seedProjects, setTheme } from './databases_helpers';

// Screenshots of every database view and popover at 1440x900 in four themes, for visual review.
// Runs only with DB_SCREENS=1; writes to DB_SCREENS_DIR (default .cache/db-test-results/screens).
const DIR = process.env.DB_SCREENS_DIR ?? '.cache/db-test-results/screens';

const THEMES: [string, string, 'light' | 'dark'][] = [
  ['flexoki-light', 'builtin:flexoki', 'light'],
  ['github-dark', 'builtin:github', 'dark'],
  ['catppuccin-dark', 'builtin:catppuccin', 'dark'],
  ['border-light', 'builtin:border', 'light'],
];

for (const [tag, theme, scheme] of THEMES) {
  test(`database screenshots: ${tag}`, async ({ app: page, isMobile }) => {
    test.skip(isMobile || !process.env.DB_SCREENS, 'desktop review, set DB_SCREENS=1 to run');
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await boot(page);
    await addImage(page, 'Tracker/garden.png');
    await seedProjects(page);
    await seed(page, { 'Notes/Embedded.md': '# Weekly review\n\nThe projects table, embedded:\n\n![[Tracker.base]]\n\nAnd a list view:\n\n![[Tracker.base#List]]\n' });
    await setTheme(page, theme, scheme);
    const shot = (name: string) => page.screenshot({ path: `${DIR}/${tag}-${name}.png`, animations: 'disabled' });

    await openFile(page, 'Tracker/Tracker.base');
    await expect(page.locator('.db-tbody .db-tr')).toHaveCount(7, { timeout: 20_000 });
    await shot('table');

    // Focused cell and hover affordance.
    await page.locator('.db-tbody .db-tr').nth(1).locator('.db-td[data-col="impact"]').click();
    await page.locator('.db-tbody .db-tr').nth(2).hover();
    await shot('table-focus-hover');

    await page.locator('.db-th[data-col="status"] .db-th-btn').click();
    await expect(page.locator('.db-header-menu')).toBeVisible();
    await shot('header-menu');
    await page.locator('.db-header-menu .db-pop-item', { hasText: 'Type' }).click();
    await shot('type-menu');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Option picker on a select cell.
    const statusCell = page.locator('.db-tbody .db-tr').first().locator('.db-td[data-col="status"]');
    await statusCell.click();
    await statusCell.click();
    await expect(page.locator('.db-option-picker')).toBeVisible();
    await shot('option-picker');
    await page.keyboard.press('Escape');

    const dueCell = page.locator('.db-tbody .db-tr').first().locator('.db-td[data-col="due"]');
    await dueCell.click();
    await page.keyboard.press('Enter');
    await expect(page.locator('.pp-datepicker')).toBeVisible();
    await shot('date-picker');
    await page.keyboard.press('Escape');

    // Filter and sort pills with their editors.
    await page.locator('.db-tool[aria-label="Filter"]').click();
    await expect(page.locator('.db-prop-picker')).toBeVisible();
    await shot('filter-picker');
    await page.locator('.db-prop-picker .db-pop-item', { hasText: 'impact' }).first().click();
    await expect(page.locator('.db-filter-pop')).toBeVisible();
    await page.locator('.db-filter-pop input[aria-label="Value"]').fill('High');
    await page.locator('.db-filter-pop input[aria-label="Value"]').press('Enter');
    await shot('filter-pill-editor');
    await page.keyboard.press('Escape');
    await page.locator('.db-th[data-col="effort"] .db-th-btn').click();
    await page.locator('.db-header-menu .db-pop-item', { hasText: 'Sort descending' }).click();
    await shot('pills');
    await page.locator('.db-tool[aria-label="Sort"]').click();
    await shot('sort-panel');
    await page.keyboard.press('Escape');
    await page.locator('.db-tool[aria-label="Properties"]').click();
    await shot('properties-panel');
    await page.keyboard.press('Escape');
    await page.locator('.db-tool[aria-label="Group"]').click();
    await shot('group-panel');
    await page.keyboard.press('Escape');

    // Grouped table, then clear everything again.
    await page.evaluate(async () => {
      const app = window.__tessera!;
      const t = await app.vault.read('Tracker/Tracker.base');
      await app.vault.modify('Tracker/Tracker.base', t.replace('    summaries:\n      effort: Sum', '    groupBy:\n      property: note.status\n      direction: ASC\n    summaries:\n      effort: Sum'));
    });
    await expect(page.locator('.db-group-tr').first()).toBeVisible();
    await shot('table-grouped');

    await page.locator('.db-tfoot .db-calc').nth(3).click();
    await shot('calc-menu');
    await page.keyboard.press('Escape');

    // Row selection and the bulk bar.
    const dataRows = page.locator('.db-tbody .db-tr:not(.db-group-tr)');
    await dataRows.nth(1).hover();
    await dataRows.nth(1).locator('.db-row-check').click();
    await dataRows.nth(2).locator('.db-row-check').click();
    await shot('bulk-bar');
    await page.keyboard.press('Escape');

    // Peek.
    await dataRows.first().locator('.bs-filename').click();
    await expect(page.locator('.db-peek')).toBeVisible();
    await page.waitForTimeout(300);
    await shot('peek');
    await page.keyboard.press('Escape');

    for (const [name, label] of [['board', 'Board'], ['gallery', 'Gallery'], ['list', 'List']] as const) {
      await page.locator('.db-tab', { hasText: label }).click();
      await page.waitForTimeout(400);
      await shot(name);
    }
    await page.locator('.db-tab', { hasText: 'All projects' }).click();
    await page.locator('.db-tab', { hasText: 'All projects' }).click();
    await shot('tab-menu');
    await page.keyboard.press('Escape');

    // Empty state.
    await page.locator('.db-search').count().then(async (n) => {
      if (!n) await page.locator('.db-tool[aria-label="Search"]').click();
    });
    await page.locator('.db-search input').fill('zzzz nothing');
    await page.waitForTimeout(300);
    await shot('search-empty');
    await page.locator('.db-search input').fill('');

    await page.evaluate(() => window.__tessera!.workspace.openFile('Notes/Embedded.md', { state: { mode: 'reading' } }));
    await expect(page.locator('.md-embed-base .db-root:visible').first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(500);
    await shot('embed-reading');
    await page.evaluate(() => window.__tessera!.workspace.openFile('Notes/Embedded.md', { state: { mode: 'live' } }));
    await page.waitForTimeout(800);
    await shot('embed-live');
  });
}
