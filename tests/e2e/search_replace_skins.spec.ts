import { expect, test } from './harness';
import { boot, pickTheme, SKIN_IDS, type Scheme } from './skin_acceptance_support';
import { measurePreview } from './replace_preview_support';

// The replace preview in the default theme and the three skins, light and dark: the struck-out text
// and its replacement are both visible inside each row, including Editorial's concordance layout.

const SHOTS = process.env.REPLACE_SHOTS_DIR ?? 'test-results/replace-shots';

for (const scheme of ['light', 'dark'] as Scheme[]) {
  for (const skin of ['default', ...SKIN_IDS] as const) {
    test(`${skin} ${scheme}: replace preview`, async ({ app: page }, info) => {
      test.skip(info.project.name === 'mobile', 'the search pane is a desktop sidebar');
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1300, height: 860 });
      await boot(page, scheme);
      if (skin !== 'default') await pickTheme(page, `builtin:${skin}`);
      await page.evaluate(() => window.__tessera!.commands.execute('global-search:replace'));
      await page.locator('.sr-input-field').first().fill('salinity reading');
      await page.locator('.sr-input-field').first().fill('"salinity reading"');
      await page.locator('[data-testid=replace-input]').fill('salt reading');
      await page.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(page.locator('[data-testid=replace-summary]')).toHaveText(/matches in \d+ notes/, { timeout: 15_000 });
      const row = page.locator('.rp-match').nth(1);
      await row.hover();
      for (const part of ['.rp-old', '.rp-new']) {
        const box = (await row.locator(part).boundingBox())!;
        const rowBox = (await row.boundingBox())!;
        expect(box.width, `${part} is visible`).toBeGreaterThan(8);
        expect(box.x + box.width, `${part} stays in its row`).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1);
      }
      if (skin === 'editorial') await expect(page.locator('.sr.is-concordance')).toBeVisible();
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${SHOTS}/replace_${skin}_${scheme}.png`, clip: { x: 0, y: 0, width: 700, height: 600 } });

      // Narrow sidebars: rows fit, context shows on both sides, line numbers and the count stay readable,
      // the preview text keeps AA contrast, and the keyboard selection is visible with its buttons.
      await page.mouse.move(900, 500);
      for (const width of [240, 272, 300]) {
        await page.evaluate((w) => (window.__tessera!.workspace as unknown as { setSidebarWidth(s: string, w: number): void }).setSidebarWidth('left', w), width);
        await page.waitForTimeout(300);
        await page.locator('[data-testid=replace-input]').focus();
        await page.keyboard.press('Enter');
        for (let i = 0; i < 3 && !(await page.locator('.rp-match.is-selected').count()); i++) await page.keyboard.press('ArrowDown');
        await expect(page.locator('.rp-match.is-selected')).toHaveCount(1);
        const problems = await page.evaluate(measurePreview);
        expect(problems, `${skin} ${scheme} at ${width} px`).toEqual([]);
        await page.screenshot({ path: `${SHOTS}/replace_${skin}_${scheme}_${width}.png`, clip: { x: 0, y: 0, width: width + 60, height: 520 } });
      }
    });
  }
}
