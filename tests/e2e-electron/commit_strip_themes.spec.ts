import { expect, test } from '@playwright/test';
import { launch, waitForWorkspace, type Launched } from './electron_harness';
import { GIT_ENV, makeStripRepo, STRIP_COMMIT_SIZES } from './commit_strip_fixtures';

/*
 * The commit strip in every core theme: shaded by commit size with the default theme, Editorial and
 * Instrument, colored by folder with Mosaic. The vault is a throwaway git repository without a remote.
 */

const level = (size: number) => (size >= 9 ? '4' : size >= 4 ? '3' : size >= 2 ? '2' : '1');
const expectedLevels = [...STRIP_COMMIT_SIZES].reverse().slice(0, 30).map(level);

const THEMES = [
  { name: 'default', themeName: '', glaze: false },
  { name: 'editorial', themeName: 'builtin:editorial', glaze: false },
  { name: 'instrument', themeName: 'builtin:instrument', glaze: false },
  { name: 'mosaic', themeName: 'builtin:mosaic', glaze: true },
] as const;

test.skip(process.platform !== 'darwin', 'launches the macOS Electron shell');

test.describe('commit strip in each core theme', () => {
  test.describe.configure({ mode: 'serial' });
  let l: Launched;

  test.beforeAll(async () => {
    l = await launch({ vault: makeStripRepo(), env: GIT_ENV });
    await waitForWorkspace(l.page);
    await l.page.waitForFunction(() => !!window.__tessera!.commands.get('git:open'), null, { timeout: 30_000 });
    await l.page.evaluate(() => window.__tessera!.commands.execute('git:open'));
    await l.page.waitForSelector('.gs');
  });
  test.afterAll(async () => {
    await l?.app.close().catch(() => undefined);
  });

  for (const scheme of ['light', 'dark'] as const) {
    for (const theme of THEMES) {
      test(`${theme.name} ${scheme}: tiles carry size levels${theme.glaze ? ' and folder colors' : ''}`, async () => {
        const { page } = l;
        await page.evaluate(async (args: { themeName: string; mode: 'light' | 'dark' }) => {
          window.__tessera!.settings.set('appearance', 'themeName', args.themeName);
          window.__tessera!.settings.set('appearance', 'theme', args.mode);
        }, { themeName: theme.themeName, mode: scheme });
        await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
        await expect.poll(() => page.locator('html').getAttribute('data-layout-folder-color').then((v) => v === 'on'), { timeout: 15_000 }).toBe(theme.glaze);
        await expect(page.locator('.cs-strip .cs-tile')).toHaveCount(STRIP_COMMIT_SIZES.length, { timeout: 15_000 });
        expect(await page.locator('.cs-tile').evaluateAll((tiles) => tiles.map((tile) => (tile as HTMLElement).dataset.level))).toEqual(expectedLevels);
        await expect(page.locator('.cs-note')).toHaveText(theme.glaze ? 'by folder touched' : 'by files changed');
        const glazed = await page.locator('.cs-tile[data-glaze]').count();
        if (theme.glaze) expect(glazed, 'Mosaic colors tiles by folder').toBeGreaterThan(0);
        else expect(glazed, 'no folder colors outside Mosaic').toBe(0);
        const fills = await page.locator('.cs-tile').evaluateAll((tiles) => {
          const byLevel: Record<string, string> = {};
          for (const tile of tiles) byLevel[(tile as HTMLElement).dataset.level!] = getComputedStyle(tile, '::before').backgroundColor;
          return byLevel;
        });
        if (!theme.glaze) expect(new Set(Object.values(fills)).size, 'four distinct fills').toBe(4);
      });
    }
  }

  test('a tile opens the diff of its commit and labels carry the file count', async () => {
    const { page } = l;
    const labels = await page.locator('.cs-tile').evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('aria-label')));
    expect(labels[0]).toMatch(/^Record 7 survey notes · 7 files · /);
    expect(labels[STRIP_COMMIT_SIZES.length - 1]).toMatch(/^Record 1 survey note · 1 file · /);
    await page.locator('.cs-tile').nth(STRIP_COMMIT_SIZES.length - 1).click();
    await expect(page.locator('.gd')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.gd-file, .gd-filename').first()).toBeVisible({ timeout: 15_000 });
  });
});
