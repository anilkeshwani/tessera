import { expect, test, type Page } from '@playwright/test';
import { bundleCanvasFixture, ORIGIN, routeCanvasFixture, type FixtureBundle } from './canvas_bundle';

// Canvas keys are keybinding rules on commands, so a user rule moves them like any other key.

let bundle: FixtureBundle;

test.beforeAll(async () => {
  bundle = await bundleCanvasFixture();
});

const zoom = (page: Page) => page.locator('.cv-zoom').innerText();

test('a rebound canvas key runs the canvas command and the old key stops', async ({ page }, info) => {
  test.skip(info.project.name === 'mobile', 'desktop keyboard only');
  await routeCanvasFixture(page.context(), bundle);
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => (window as any).__canvasFixture?.ready);
  await page.waitForSelector('.cv-node');

  await page.evaluate(() => {
    const commands = (window as any).__canvasFixture.commands;
    commands.setUserRules([
      { key: 'shift+1', command: '-canvas:zoom-to-fit', when: 'canvasFocus' },
      { key: 'shift+3', command: 'canvas:zoom-to-fit', when: 'canvasFocus' },
      { key: 'mod+shift+a', command: 'canvas:select-all', when: 'canvasFocus' },
    ]);
  });
  // Reset to 100% so a fit visibly changes the zoom label.
  await page.locator('.cv-zoom').click();
  await expect.poll(() => zoom(page)).toBe('100%');
  await page.locator('.cv-root').focus();

  await page.keyboard.press('Shift+Digit1');
  await page.waitForTimeout(200);
  expect(await zoom(page)).toBe('100%');

  await page.keyboard.press('Shift+Digit3');
  await expect.poll(() => zoom(page)).not.toBe('100%');

  // A key added beside the default works too, and the default still does.
  await page.keyboard.press('ControlOrMeta+Shift+a');
  await expect(page.locator('.cv-node.is-selected')).toHaveCount(await page.locator('.cv-node').count());
  await page.keyboard.press('Escape');
  await expect(page.locator('.cv-node.is-selected')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('.cv-node.is-selected')).not.toHaveCount(0);
});
