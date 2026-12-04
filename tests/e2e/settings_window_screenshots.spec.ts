import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { ORIGIN, test } from './harness';

// Visual review: every settings tab, the theme picker and the start screen. Shots go to SETTINGS_SHOTS_DIR.
const DIR = process.env.SETTINGS_SHOTS_DIR;
test.skip(!DIR, 'set SETTINGS_SHOTS_DIR to take screenshots');
if (DIR) mkdirSync(DIR, { recursive: true });

test.use({ viewport: { width: 1440, height: 900 } });

const THEMES = [
  { name: 'default-light', scheme: 'light', theme: '' },
  { name: 'default-dark', scheme: 'dark', theme: '' },
  { name: 'flexoki-light', scheme: 'light', theme: 'builtin:flexoki' },
  { name: 'github-dark', scheme: 'dark', theme: 'builtin:github' },
] as const;
const TABS = ['general', 'editor', 'files', 'appearance', 'hotkeys', 'features', 'snippets', 'plugins'];

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

const settle = (page: Page) => page.waitForTimeout(500);

test('settings tabs, theme picker and start screen', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  test.setTimeout(180_000);
  await boot(page);
  for (const t of THEMES) {
    await page.evaluate(([scheme, theme]) => {
      const s = window.__tessera!.settings;
      s.set('appearance', 'theme', scheme as 'light');
      s.set('appearance', 'themeName', theme);
    }, [t.scheme, t.theme]);
    await settle(page);
    for (const id of TABS) {
      await page.evaluate((i) => window.__tessera!.ui.openSettings(i), id);
      await page.waitForSelector('.modal-settings .settings-content-body .settings-tab');
      await settle(page);
      await page.screenshot({ path: join(DIR!, `${t.name}-tab-${id}.png`) });
      if (id === 'appearance') {
        await page.locator('.settings-content-body').evaluate((el) => el.scrollTo({ top: 500 }));
        await settle(page);
        await page.screenshot({ path: join(DIR!, `${t.name}-tab-appearance-themes.png`) });
        await page.locator('.settings-content-body').evaluate((el) => el.scrollTo({ top: 5000 }));
        await settle(page);
        await page.screenshot({ path: join(DIR!, `${t.name}-tab-appearance-text.png`) });
      }
      if (id === 'editor' && t.name === 'default-light') {
        await page.locator('.settings-search-input').fill('line');
        await settle(page);
        await page.screenshot({ path: join(DIR!, `${t.name}-search.png`) });
      }
      await page.keyboard.press('Escape');
      if (await page.locator('.modal-settings').count()) await page.keyboard.press('Escape');
    }
  }
  await page.evaluate(() => {
    const s = window.__tessera!.settings;
    s.set('appearance', 'themeName', '');
    s.set('appearance', 'theme', 'light');
    s.set('editor', 'tabSize', 6);
  });
  await page.setViewportSize({ width: 900, height: 700 });
  for (const id of ['files', 'appearance']) {
    await page.evaluate((i) => window.__tessera!.ui.openSettings(i), id);
    await page.waitForSelector('.modal-settings .settings-tab');
    await settle(page);
    await page.screenshot({ path: join(DIR!, `narrow-900-${id}.png`) });
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
    await page.waitForSelector('.start-panel');
    await settle(page);
    await page.screenshot({ path: join(DIR!, `start-${scheme}.png`) });
    await page.setViewportSize({ width: 560, height: 700 });
    await settle(page);
    await page.screenshot({ path: join(DIR!, `start-${scheme}-narrow.png`) });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press('Enter');
    await page.waitForSelector('.ws-root');
  }
});
