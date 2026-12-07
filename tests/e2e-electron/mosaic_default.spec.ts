import { expect, test } from '@playwright/test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, waitForWorkspace } from './electron_harness';

test('the native window and a fresh vault use the Mosaic palette', async () => {
  const profile = tempDir('mosaic-profile');
  const vault = tempDir('mosaic-vault');
  writeFileSync(join(vault, 'Welcome.md'), '# Lantern Cove\n');
  try {
    const { app, page } = await launch({ userData: profile, themeSeed: null, env: { TESSERA_TEST_PICK_FOLDER: vault } });
    try {
      const native = await app.evaluate(({ BrowserWindow, nativeTheme }) => ({
        dark: nativeTheme.shouldUseDarkColors,
        background: BrowserWindow.getAllWindows()[0].getBackgroundColor(),
      }));
      expect(native.background.toLowerCase()).toBe(native.dark ? '#0f1416' : '#dfe4df');
      await page.emulateMedia({ colorScheme: null });
      await page.reload();
      const body = page.locator('body');
      const background = native.dark ? 'rgb(15, 20, 22)' : 'rgb(223, 228, 223)';
      await expect(page.locator('.start-panel[data-skin-ready]')).toBeVisible();
      await expect(body).toHaveCSS('background-color', background);
      await page.getByRole('button', { name: 'Open folder as vault' }).click();
      await waitForWorkspace(page);
      await expect(body).toHaveCSS('background-color', background);
      await expect(page.locator('html')).toHaveAttribute('data-layout-folder-color', 'on');
      expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.themeName)).toBe('builtin:mosaic');
    } finally {
      await app.close();
    }
  } finally {
    rmSync(profile, { recursive: true, force: true });
    rmSync(vault, { recursive: true, force: true });
  }
});
