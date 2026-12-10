import { synthetic } from './diagram_perf_measure';
import { boot, expect, seed, test } from './panes_harness';

type Stage = HTMLElement & { dgSession: { loaded(): boolean; engine: { call(m: string, ...a: unknown[]): Promise<unknown> } } };

test.describe('diagram view', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  // Ctrl+wheel zoom applies its steps after a short delay; a zoom the user sets meanwhile must win.
  test('a zoom set right after a wheel zoom keeps its scale', async ({ app: page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await boot(page);
    await seed(page, { 'Grid.drawio': synthetic(200) });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Grid.drawio'));
    await expect.poll(() => page.evaluate(() => (document.querySelector('.dg-stage') as Stage | null)?.dgSession.loaded() ?? false), { timeout: 60_000 }).toBe(true);
    const box = (await page.locator('.dg-stage iframe').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -120);
    await page.keyboard.up('Control');
    const set = await page.evaluate(() => (document.querySelector('.dg-stage') as Stage).dgSession.engine.call('zoom', 'set', 0.5));
    expect(set).toBe(0.5);
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (document.querySelector('.dg-stage') as Stage).dgSession.engine.call('zoom', 'get'))).toBe(0.5);
  });
});
