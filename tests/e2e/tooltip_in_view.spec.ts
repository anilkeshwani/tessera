import { expect, test } from './harness';
import { boot } from './qa_helpers';

test.describe('tooltips stay inside the window', () => {
  test.skip(({ isMobile }) => !!isMobile, 'tooltips need a mouse');

  test('a tooltip for a control at the window edge is fully visible', async ({ app: page }) => {
    await boot(page);
    const width = page.viewportSize()!.width;
    const anchors = page.locator('[aria-label]:visible');
    const boxes = await anchors.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().left));
    // The controls nearest the left and right edges are the ones whose labels were cut off.
    const order = boxes.map((left, i) => ({ left, i })).sort((a, b) => a.left - b.left);
    let checked = 0;
    for (const { i } of [...order.slice(0, 4), ...order.slice(-3)]) {
      await anchors.nth(i).hover();
      const tip = page.locator('.tooltip');
      if (!(await tip.waitFor({ timeout: 1200 }).then(() => true, () => false))) continue;
      await page.waitForTimeout(60);
      const r = (await tip.boundingBox())!;
      expect(r.x).toBeGreaterThanOrEqual(0);
      expect(r.x + r.width).toBeLessThanOrEqual(width);
      checked++;
      await page.mouse.move(width / 2, 400);
    }
    expect(checked).toBeGreaterThan(1);
  });
});
