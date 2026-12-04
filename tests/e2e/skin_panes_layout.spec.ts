import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed, setTheme, test } from './panes_harness';

// Pane layout options of the skins, on with the default theme and off again: folder colors in the
// explorer, tabs and panes, and concordance search results.
const SHOTS = process.env.SKIN_SHOTS_DIR;

const FILES: Record<string, string> = {
  'Field logs/2026-08-14 Low tide.md': '# Low tide\n\nH transect at dawn. Storm damage was light on the north face.\n',
  'Field logs/2026-08-15 Night survey.md': '# Night survey\n\nM2 at 02:40, sculpins at the surface. See [[Oxygen swings in high pools]].\n',
  'Pools/Oxygen swings in high pools.md': '# Oxygen swings in high pools\n\nHigh pools lose contact with the sea. Storm damage to the logger housing on H4.\n\nThe pins moved about two meters; storm damage to pins 31 to 36.\n',
  'Pools/Pool H4 profile.md': '# Pool H4 profile\n\nShallow, 18% coralline cover. Links to [[Oxygen swings in high pools]].\n',
  'Methods/Optode calibration.md': '# Optode calibration\n\nScale for storm damage: 0 intact, 1 scuffed, 2 torn, 3 gone.\n',
  'Questions to chase.md': '# Questions\n\nDoes storm damage reset the clock?\n',
};

async function setLayout(page: Page, layout: Record<string, string>) {
  await page.evaluate((l) => window.__tessera!.settings.set('appearance', 'layout', l), layout);
}

const glazeCount = (page: Page) => page.evaluate(() => document.querySelectorAll('[data-glaze], [data-glaze-pos], [data-glaze-top]').length);

test.describe('skin pane layout options', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('folderColor colors folders, tabs and pane rows, and leaves no trace when off', async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page);
    await seed(page, FILES);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Pools/Oxygen swings in high pools.md'));
    await reveal(page, 'file-explorer');
    await expect(page.locator('.fx-row[data-path="Pools"]')).toBeVisible();
    expect(await glazeCount(page)).toBe(0);

    await setLayout(page, { folderColor: 'on' });
    await expect(page.locator('html')).toHaveAttribute('data-layout-folder-color', 'on');
    await expect(page.locator('.fx-row[data-path="Pools"][data-glaze-top]')).toBeVisible({ timeout: 10_000 });
    const glaze = await page.locator('.fx-row[data-path="Pools"]').getAttribute('data-glaze');
    expect(Number(glaze)).toBeGreaterThanOrEqual(1);
    // The open folder is a tile: its own row opens it and its notes share its glaze.
    await expect(page.locator('.fx-list .vlist-row[data-glaze-pos="first"]:has(.fx-row[data-path="Pools"])')).toHaveCount(1);
    await expect(page.locator('.fx-row[data-path="Pools/Pool H4 profile.md"]')).toHaveAttribute('data-glaze', glaze!);
    await expect(page.locator('.fx-row[data-path="Questions to chase.md"]')).not.toHaveAttribute('data-glaze', /.+/);
    await expect(page.locator('.ws-tab.is-active')).toHaveAttribute('data-glaze', glaze!);
    // The top-level folder icon draws as a filled square of the glaze.
    const bg = await page.locator('.fx-row[data-path="Pools"] .fx-icon').evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(bg).not.toBe('rgba(0, 0, 0, 0)');
    if (SHOTS) {
      await page.screenshot({ path: `${SHOTS}/folder-color-light.png` });
      await setTheme(page, 'dark');
      await page.screenshot({ path: `${SHOTS}/folder-color-dark.png` });
      await setTheme(page, 'light');
    }

    await reveal(page, 'search');
    await page.locator('.sr-input-field').fill('storm damage');
    await expect(page.locator('.sr-file .ps-file-label[data-glaze]').first()).toBeVisible({ timeout: 10_000 });

    await setLayout(page, { folderColor: 'off' });
    await expect(page.locator('html')).not.toHaveAttribute('data-layout-folder-color', /.+/);
    await expect.poll(() => glazeCount(page)).toBe(0);
  });

  test('concordance aligns hits in one column when the pane is wide, and falls back when narrow or off', async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page);
    await seed(page, FILES);
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { setSidebarWidth(side: string, w: number): void }).setSidebarWidth('left', 520));
    await reveal(page, 'search');
    await page.locator('.sr-input-field').fill('storm damage');
    await expect(page.locator('.sr-match').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.sr.is-concordance')).toHaveCount(0);
    await expect(page.locator('.sr-snip-num')).toHaveCount(0);

    await setLayout(page, { searchResults: 'concordance' });
    await expect(page.locator('.sr.is-concordance')).toBeVisible();
    await expect(page.locator('.sr-snip-num').first()).toBeVisible();
    const lefts = await page.locator('.sr-match .sr-snip-hit').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(lefts.length).toBeGreaterThan(2);
    expect(new Set(lefts).size).toBe(1);
    if (SHOTS) {
      await page.screenshot({ path: `${SHOTS}/concordance-light.png` });
      await setTheme(page, 'dark');
      await page.screenshot({ path: `${SHOTS}/concordance-dark.png` });
      await setTheme(page, 'light');
    }

    // Narrower than the breakpoint the pane keeps today's snippets.
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { setSidebarWidth(side: string, w: number): void }).setSidebarWidth('left', 300));
    await expect(page.locator('.sr.is-concordance')).toHaveCount(0);
    await page.evaluate(() => (window.__tessera!.workspace as unknown as { setSidebarWidth(side: string, w: number): void }).setSidebarWidth('left', 520));
    await expect(page.locator('.sr.is-concordance')).toBeVisible();

    await setLayout(page, { searchResults: 'snippets' });
    await expect(page.locator('.sr.is-concordance')).toHaveCount(0);
    await expect(page.locator('.sr-snip-num')).toHaveCount(0);
  });
});
