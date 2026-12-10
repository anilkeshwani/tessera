import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// Settings nav items carry a quiet count where one means something, and a theme can make the
// fields in settings rows borderless through tokens.

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'light'));
}

const open = async (page: Page, tab = 'editor') => {
  await page.evaluate((t) => window.__tessera!.ui.openSettings(t), tab);
  await page.waitForSelector('.modal-settings .settings-content-body');
};

const useTheme = async (page: Page, key: string) => {
  await page.evaluate((k) => window.__tessera!.settings.set('appearance', 'themeName', k), key);
  await page.waitForFunction((k) => ((document.getElementById('tessera-theme')?.textContent ?? '').length > 100) === !!k, key);
};

const fieldStyle = (page: Page) =>
  page.locator('.modal-settings .settings-tab .select').first().evaluate((el) => {
    const s = getComputedStyle(el);
    return { top: s.borderTopWidth, bottom: s.borderBottomWidth, radius: s.borderTopLeftRadius, bg: s.backgroundColor };
  });

test.describe('settings nav counts and field style', () => {
  test('counts installed snippets live and names them', async ({ app: page, isMobile }) => {
    await boot(page);
    await open(page);
    const snippets = page.locator('.settings-nav-item[data-tab=snippets]');
    await expect(snippets.locator('.settings-nav-count')).toHaveCount(0);
    await expect(page.locator('.settings-nav-item[data-tab=editor] .settings-nav-count')).toHaveCount(0);
    await page.evaluate(async () => {
      await window.__tessera!.fs.writeText('.tessera/snippets/one.css', '');
      await window.__tessera!.fs.writeText('.tessera/snippets/two.css', '');
      await window.__tessera!.commands.execute('snippets:reload');
    });
    await expect(snippets.locator('.settings-nav-count')).toHaveText('2');
    await expect(snippets).toHaveAttribute('aria-label', 'CSS snippets, 2 installed');
    // Phone settings open on the tab's page; Back shows the section list.
    if (isMobile) await page.locator('.modal-settings button[aria-label="Back"]:visible').click();
    await expect(page.getByRole('button', { name: 'CSS snippets, 2 installed' })).toBeVisible();
  });

  test('the stock theme keeps boxed fields and skins switch them', async ({ app: page }) => {
    await boot(page);
    await open(page);
    expect(await fieldStyle(page)).toMatchObject({ top: '1px', bottom: '1px' });
    await page.keyboard.press('Escape');

    await useTheme(page, 'builtin:editorial');
    await open(page);
    expect(await fieldStyle(page)).toMatchObject({ top: '0px', bottom: '1px', radius: '0px', bg: 'rgba(0, 0, 0, 0)' });
    const field = page.locator('.modal-settings .settings-tab .select').first();
    await field.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    expect(await field.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
    await page.keyboard.press('Escape');

    await useTheme(page, 'builtin:instrument');
    await open(page);
    const inst = await fieldStyle(page);
    expect(inst).toMatchObject({ top: '0px', bottom: '1px' });
    expect(inst.bg).not.toBe('rgba(0, 0, 0, 0)');
  });

  test('screenshots of the settings window in each skin', async ({ app: page }) => {
    test.skip(!process.env.SETTINGS_SHOTS, 'set SETTINGS_SHOTS to a folder to save screenshots');
    await boot(page);
    await page.evaluate(async () => {
      await window.__tessera!.fs.writeText('.tessera/snippets/one.css', '');
      await window.__tessera!.commands.execute('snippets:reload');
    });
    for (const skin of ['mosaic', 'editorial', 'instrument']) {
      await useTheme(page, `builtin:${skin}`);
      for (const scheme of ['light', 'dark'] as const) {
        await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
        await open(page);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${process.env.SETTINGS_SHOTS}/settings-${skin}-${scheme}.png` });
        await page.keyboard.press('Escape');
      }
    }
  });
});
