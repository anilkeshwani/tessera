import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root.is-mobile', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(350);
  // SHELL_SCREENS_DIR redirects shots when other runs share test-results/.
  await page.screenshot({ path: `${process.env.SHELL_SCREENS_DIR ?? 'test-results/screens'}/${name}.png` });
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => window.__tessera!.settings.set('appearance', 'theme', t), theme);
}

/** Dispatches a horizontal touch drag on an element, as an edge swipe would. */
async function swipe(page: Page, fromX: number, toX: number, y: number): Promise<void> {
  await page.evaluate(
    ({ fromX, toX, y }) => {
      const target = document.querySelector('.mb-main') as HTMLElement;
      const touch = (x: number) => new Touch({ identifier: 1, target, clientX: x, clientY: y });
      const fire = (type: string, x: number) =>
        target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch(x)], changedTouches: [touch(x)] }));
      fire('touchstart', fromX);
      const steps = 8;
      for (let i = 1; i <= steps; i++) fire('touchmove', fromX + ((toX - fromX) * i) / steps);
      fire('touchend', toX);
    },
    { fromX, toX, y },
  );
}

test.describe('mobile shell', () => {
  test.skip(({ isMobile }) => !isMobile, 'mobile only');

  test('boots into the phone layout', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(page.locator('.mb-topbar')).toBeVisible();
    await expect(page.locator('.mb-navbar')).toBeVisible();
    await expect(page.locator('.ws-tabstrip')).toHaveCount(0);
  });

  test('marks the body and lifts the toolbar above the keyboard inset', async ({ app: page }) => {
    await boot(page);
    await expect(page.locator('body')).toHaveClass(/is-mobile/);
    // One synchronous measurement: a visualViewport resize between two round trips (the emulated
    // viewport settling after boot, common on slower runners) would reset the inset to 0.
    const lift = await page.evaluate(() => {
      const slot = document.getElementById('mobile-toolbar-slot')!;
      const root = document.querySelector('.ws-root') as HTMLElement;
      slot.classList.add('is-visible');
      const before = slot.getBoundingClientRect().bottom;
      root.style.setProperty('--keyboard-inset', '300px');
      const after = slot.getBoundingClientRect().bottom;
      root.style.setProperty('--keyboard-inset', '0px');
      return before - after;
    });
    expect(lift).toBeCloseTo(300, 0);
  });

  test('left drawer opens from the top bar and opens a file', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(() => window.__tessera!.vault.create('Mobile note.md', '# Mobile'));
    await page.locator('[data-testid=mobile-left]').tap();
    await expect(page.locator('.mb-drawer.is-left')).toHaveClass(/is-open/);
    await page.locator('.fx-row[data-path="Mobile note.md"]').tap();
    await expect(page.locator('.mb-drawer.is-left')).not.toHaveClass(/is-open/);
    await expect(page.locator('.mb-title-text')).toHaveText('Mobile note');
  });

  test('drawers follow a swipe', async ({ app: page }) => {
    await boot(page);
    await swipe(page, 20, 300, 400);
    await expect(page.locator('.mb-drawer.is-left')).toHaveClass(/is-open/);
    await page.locator('.mb-backdrop').click({ position: { x: 380, y: 300 } });
    await expect(page.locator('.mb-drawer.is-left')).not.toHaveClass(/is-open/);
    await page.evaluate(() => window.__tessera!.workspace.registerPane({ id: 'test-right', title: 'Right', icon: 'list', side: 'right', component: () => document.createTextNode('Right pane') as never }));
    await swipe(page, 380, 80, 400);
    await expect(page.locator('.mb-drawer.is-right')).toHaveClass(/is-open/);
  });

  test('tab switcher sheet lists tabs', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(async () => {
      const app = window.__tessera!;
      await app.vault.create('One.md', '1');
      await app.vault.create('Two.md', '2');
      await app.workspace.openFile('One.md');
      await app.workspace.openFile('Two.md', { target: 'tab' });
    });
    await page.locator('.mb-nav-tabs').tap();
    await expect(page.locator('.mb-tab-row')).toHaveCount(await page.evaluate(() => window.__tessera!.workspace.leaves().length));
    await page.locator('.mb-tab-row', { hasText: 'One' }).locator('.mb-tab-main').tap();
    await expect(page.locator('.mb-title-text')).toHaveText('One');
  });

  test('screenshots', async ({ app: page }) => {
    await boot(page);
    await page.evaluate(async () => {
      const app = window.__tessera!;
      await app.vault.create('Projects/Garden plan.md', '# Garden plan\n\nTomatoes, beans and basil.\n');
      await app.workspace.openFile('Projects/Garden plan.md');
    });
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await shot(page, `mobile-${theme}`);
      await page.locator('[data-testid=mobile-left]').tap();
      await shot(page, `mobile-drawer-${theme}`);
      await page.locator('.mb-backdrop').click({ position: { x: 390, y: 300 } });
    }
    await setTheme(page, 'light');
    await page.locator('.mb-nav-tabs').tap();
    await shot(page, 'mobile-tabs-light');
    await page.locator('.sheet-backdrop').click({ position: { x: 200, y: 50 } });
    await page.waitForTimeout(300);
    await page.locator('.mb-navbar .icon-btn[aria-label="Menu"]').tap();
    await shot(page, 'mobile-menu-light');
    await page.locator('.sheet-backdrop').click({ position: { x: 200, y: 50 } });
    await page.waitForTimeout(300);
    await page.locator('.mb-nav-plus').tap();
    await shot(page, 'mobile-switcher-light');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.ui.openSettings());
    await shot(page, 'mobile-settings-light');
    await page.locator('.settings-nav-item[data-tab="appearance"]').tap();
    await setTheme(page, 'dark');
    await shot(page, 'mobile-settings-appearance-dark');
  });
});
