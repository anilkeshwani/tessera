import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from './harness';
import { boot, closeOverlays, pickTheme, watchErrors, type Scheme, type SkinId } from './skin_acceptance_support';

/*
 * The diagram editor and the diagram diff in every theme and color scheme. The engine frame takes
 * its canvas and page colors from the app's tokens, so both must follow the scheme. Screenshots go
 * to test-results/diagram-skins for review.
 */
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const THEMES: ('' | SkinId)[] = ['', 'editorial', 'instrument', 'mosaic'];
const SHOTS = join(process.cwd(), 'test-results/diagram-skins');
const fixture = (name: string) => readFile(join(process.cwd(), 'tests/fixtures/diagrams', name), 'utf8');
const luminance = (rgb: string) => {
  const [r, g, b] = (rgb.match(/[\d.]+/g) ?? ['0', '0', '0']).slice(0, 3).map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

for (const scheme of ['light', 'dark'] as const) {
  for (const theme of THEMES) {
    test(`diagram editor and diff: ${theme || 'default'} (${scheme})`, async ({ app: page }) => {
      test.setTimeout(120_000);
      const errors = watchErrors(page);
      await boot(page, scheme as Scheme);
      await pickTheme(page, theme ? (`builtin:${theme}` as const) : '');
      const oldText = await fixture('compare_old.drawio');
      const newText = await fixture('compare_new.drawio');
      await page.evaluate(async ([a, b]) => {
        const v = window.__tessera!.vault;
        await v.create('Services old.drawio', a);
        await v.create('Services.drawio', b);
      }, [oldText, newText] as const);
      await closeOverlays(page);

      await page.evaluate(() => window.__tessera!.workspace.openFile('Services.drawio'));
      await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
      const frame = page.locator('.dg-stage iframe').contentFrame();
      await expect(frame.locator('.geDiagramContainer svg')).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(500);
      const canvas = await frame.locator('.geDiagramContainer').evaluate((el) => getComputedStyle(el).backgroundColor);
      if (scheme === 'dark') expect(luminance(canvas), `canvas ${canvas}`).toBeLessThan(110);
      else expect(luminance(canvas), `canvas ${canvas}`).toBeGreaterThan(150);
      // The page follows the scheme too: the engine would otherwise invert a dark token to light.
      const paper = await frame.locator('.geBackgroundPage').evaluate((el) => getComputedStyle(el).backgroundColor);
      if (scheme === 'dark') expect(luminance(paper), `page ${paper}`).toBeLessThan(110);
      else expect(luminance(paper), `page ${paper}`).toBeGreaterThan(150);
      // The grid keeps the theme's color in both schemes, with no fallback to the engine's own.
      const grid = await frame.locator('.geBackgroundPage').evaluate((el) => {
        const m = /base64,([^"')]+)/.exec(getComputedStyle(el).backgroundImage);
        return m ? atob(m[1]) : '';
      });
      expect(grid).toContain('<pattern');
      expect(grid).not.toMatch(/light-dark\(light-dark|#ededed/);
      await page.screenshot({ path: join(SHOTS, `${theme || 'default'}-${scheme}-editor.png`) });

      await page.evaluate(() => window.__tessera!.commands.execute('diagrams:compare-with-file'));
      await page.keyboard.type('Services old.drawio');
      await page.keyboard.press('Enter');
      const view = page.getByTestId('diagram-diff');
      await expect(view).toBeVisible();
      const frames = view.locator('.dgd-stage iframe');
      for (const i of [0, 1]) await expect(frames.nth(i).contentFrame().locator('.geDiagramContainer svg')).toBeVisible({ timeout: 30_000 });
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(SHOTS, `${theme || 'default'}-${scheme}-diff.png`) });
      expect(await errors()).toEqual([]);
    });
  }
}
