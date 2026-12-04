import { expect, test } from './harness';
import type { Page } from '@playwright/test';
import { boot, closeOverlays, command, layoutAttrs, openGraph, pickTheme, type Scheme, type SkinId } from './skin_acceptance_support';

/*
 * The global graph's Web/Mosaic toggle is on in every theme: the default theme, Editorial, Instrument
 * and Mosaic. Each theme draws the mosaic with its own node, caption and control tokens; the layout
 * option `graphMosaic: off` hides the toggle.
 */
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

interface Probe {
  isMosaic: boolean;
  mosaic: { start: number; dir: number } | null;
  captionCache: { mosaic: boolean; items: { text: string }[] } | null;
  positions: Float32Array;
}
const probe = <T>(page: Page, fn: (g: Probe) => T): Promise<T> =>
  page.locator('.gr-view:not(.is-local)').first().evaluate((el, src) => (new Function('g', `return (${src})(g)`) as (g: unknown) => unknown)((el as unknown as { __graph: unknown }).__graph), fn.toString()) as Promise<T>;

const THEMES: ('' | SkinId)[] = ['', 'editorial', 'instrument', 'mosaic'];

for (const scheme of ['light', 'dark'] as const) {
  for (const theme of THEMES) {
    test(`web and mosaic toggle: ${theme || 'default'} (${scheme})`, async ({ app: page }) => {
      test.setTimeout(120_000);
      await boot(page, scheme as Scheme);
      await pickTheme(page, theme ? (`builtin:${theme}` as const) : '');
      // The option starts on, so no theme writes an attribute for it.
      expect((await layoutAttrs(page))['graph-mosaic']).toBeUndefined();
      await openGraph(page);
      const view = page.locator('.gr-view:not(.is-local)').first();
      const toggle = view.locator('.gr-mosaic-toggle');
      const web = toggle.getByRole('button', { name: 'Web' });
      const mosaic = toggle.getByRole('button', { name: 'Mosaic' });
      await expect(toggle).toBeVisible();
      await expect(web).toHaveAttribute('aria-pressed', 'true');
      await expect(mosaic).toHaveAttribute('aria-pressed', 'false');

      // Keyboard: Tab from Web reaches Mosaic with a visible focus ring, and Enter turns it on.
      await web.focus();
      await page.keyboard.press('Tab');
      await expect(mosaic).toBeFocused();
      expect(await mosaic.evaluate((el) => getComputedStyle(el).boxShadow), 'focus ring').not.toBe('none');
      const before = await probe(page, (g) => Array.from(g.positions));
      await page.keyboard.press('Enter');
      await expect(mosaic).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => probe(page, (g) => g.isMosaic)).toBe(true);
      await expect.poll(() => probe(page, (g) => g.mosaic?.start === -1), { timeout: 10_000 }).toBe(true);

      // Captions show in mosaic mode whatever the theme's caption token says: one per top-level folder.
      const captions = await probe(page, (g) => (g.captionCache?.mosaic ? g.captionCache.items.map((c) => c.text).sort() : []));
      expect(captions).toEqual(['Fieldwork', 'Habitats', 'Methods', 'Questions']);
      await expect(page.locator('.gr-view:not(.is-local) canvas').first()).toBeVisible();

      // Back to the web: the force positions return and the toggle follows.
      await web.click();
      await expect(web).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => probe(page, (g) => g.mosaic === null), { timeout: 10_000 }).toBe(true);
      const after = await probe(page, (g) => Array.from(g.positions));
      expect(after.length).toBe(before.length);
      let far = 0;
      for (let i = 0; i < after.length; i++) if (Math.abs(after[i] - before[i]) > 1) far++;
      expect(far, 'nodes return to their web positions').toBe(0);

      // The layout option hides the toggle; the local graph never has one.
      await page.evaluate(() => {
        document.documentElement.dataset.layoutGraphMosaic = 'off';
        window.dispatchEvent(new CustomEvent('tessera:layout-change', { detail: ['graphMosaic'] }));
      });
      await expect(toggle).toHaveCount(0);
      await closeOverlays(page);
      await command(page, 'workspace:close');
    });
  }
}

test('mosaic transition ends in one frame under reduced motion', async ({ app: page }) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await boot(page, 'light');
  await pickTheme(page, 'builtin:editorial');
  await openGraph(page);
  await page.locator('.gr-mosaic-toggle').getByRole('button', { name: 'Mosaic' }).click();
  await expect.poll(() => probe(page, (g) => g.isMosaic)).toBe(true);
  await expect.poll(() => probe(page, (g) => g.mosaic?.start === -1), { timeout: 2000 }).toBe(true);
});
