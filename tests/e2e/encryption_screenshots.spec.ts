import type { Page } from '@playwright/test';
import { boot, expect, seed, test } from './panes_harness';
import { HAS_HOOKS, NO_HOOKS } from './encryption_hooks';
import { contextMenu, pickMenu } from './qa_helpers';

// Screenshots of the encryption UI in every skin and color scheme, for visual review, written to
// ENCRYPTION_SCREENS_DIR (default test-results/encryption).
const DIR = process.env.ENCRYPTION_SCREENS_DIR ?? 'test-results/encryption';
const PASSWORD = 'violet anchor mosaic thunder 42';
const SKINS: [string, string][] = [['vanilla', ''], ['mosaic', 'builtin:mosaic'], ['editorial', 'builtin:editorial'], ['instrument', 'builtin:instrument']];

declare global {
  interface Window {
    __tesseraEncryption?: any;
  }
}

const set = (page: Page, key: string, value: string) => page.evaluate(([k, v]) => window.__tessera!.settings.set('appearance', k as 'theme', v as 'dark'), [key, value]);
const snap = async (page: Page, name: string) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${DIR}/${name}.png` });
};
const closeModals = async (page: Page) => {
  for (let i = 0; i < 6 && (await page.locator('.modal').count()); i++) {
    const close = page.locator('.modal-close').last();
    if (await close.count()) await close.click();
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
  }
  await expect(page.locator('.modal')).toHaveCount(0);
};

test.skip(!HAS_HOOKS, NO_HOOKS);

test('screenshots of the encryption UI in every skin', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop layout');
  test.setTimeout(400_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await boot(page);
  await page.waitForFunction(() => !!window.__tesseraEncryption, undefined, { timeout: 20_000 });
  await seed(page, {
    'Journal/Locked note.md': '# Locked note\n\nPrivate text.\n',
    'Private/Plans.md': '# Plans\n',
    'Private/Taxes 2026.md': '# Taxes\n',
    'Notebook/Ideas.md': '# Ideas\n',
    'Notebook/Reading list.md': '# Reading list\n',
    'Drafts/Outline.md': '# Outline\n',
    'Welcome.md': '# Welcome\n',
  });
  await page.evaluate(async (pw) => {
    const svc = window.__tesseraEncryption;
    const note = await svc.createLock('note', 'Journal/Locked note.md.age', pw, { hint: 'the poster in the hallway', names: 'visible' });
    await svc.encryptFile(note.lock, 'Journal/Locked note.md');
    const priv = await svc.createLock('folder', 'Private', pw, { hint: '', names: 'visible' });
    await svc.encryptAll(priv.lock);
    const open = await svc.createLock('folder', 'Notebook', pw, { hint: '', names: 'visible' });
    await svc.encryptAll(open.lock);
    await svc.lock(note.lock.id);
    await svc.lock(priv.lock.id);
    const app = window.__tessera!;
    for (const f of ['Journal', 'Private', 'Notebook']) (app.workspace as any).revealFile?.(`${f}/x`);
  }, PASSWORD);
  for (const f of ['Journal', 'Private', 'Notebook']) await page.locator(`.fx-row[data-path="${f}"]`).click();
  await page.evaluate(() => window.__tessera!.workspace.openFile('Journal/Locked note.md.age'));
  await expect(page.getByTestId('encrypted-locked-view')).toBeVisible();

  for (const [skin, key] of SKINS) {
    for (const scheme of ['light', 'dark']) {
      const tag = `${skin}-${scheme}`;
      await set(page, 'theme', scheme);
      await set(page, 'themeName', key);
      await page.waitForTimeout(300);

      await snap(page, `locked-view-${tag}`);
      await page.locator('.ws-sidebar.is-left').screenshot({ path: `${DIR}/explorer-badges-${tag}.png` });

      // With the locked note's tab in front, "Unlock" focuses its own prompt; the dialog is for other tabs.
      await page.evaluate(() => {
        const app = window.__tessera!;
        const plain = app.vault.markdownFiles().find((e) => !e.path.endsWith('.age'))!;
        return app.workspace.openFile(plain.path);
      });
      await page.evaluate(() => (window.__tessera as any).commands.get('encryption:unlock').run());
      await page.getByText('Locked note', { exact: true }).last().click();
      await expect(page.locator('.enc-modal .enc-unlock')).toBeVisible();
      await page.locator('.enc-modal').getByLabel('Password', { exact: true }).fill('wrong');
      await page.locator('.enc-modal').getByRole('button', { name: 'Unlock' }).click();
      await expect(page.locator('.enc-modal [role=alert]')).toBeVisible({ timeout: 15_000 });
      await snap(page, `unlock-prompt-${tag}`);
      await closeModals(page);
      await page.evaluate(() => window.__tessera!.workspace.openFile('Journal/Locked note.md.age'));

      await contextMenu(page, page.locator('.fx-row[data-path="Drafts"]'));
      await pickMenu(page, 'Lock folder…');
      const dialog = page.locator('[data-testid=encryption-setup]');
      await dialog.getByLabel('Password', { exact: true }).fill('violet anchor');
      await dialog.getByLabel('Repeat password').fill('violet anchor');
      await dialog.getByLabel('Hint').fill('the poster in the hallway');
      await snap(page, `setup-password-${tag}`);
      await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await dialog.getByLabel('Repeat password').fill(PASSWORD);
      await dialog.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByTestId('recovery-key')).toBeVisible({ timeout: 20_000 });
      await snap(page, `setup-recovery-key-${tag}`);
      await closeModals(page);
      // Closing before conversion removes the empty lock again.
      await expect.poll(() => page.evaluate(() => !!window.__tesseraEncryption.folderLock('Drafts'))).toBe(false);

      await page.evaluate(() => window.__tessera!.ui.openSettings('encryption'));
      await expect(page.getByTestId('encryption-settings')).toBeVisible();
      await snap(page, `settings-${tag}`);
      await closeModals(page);
    }
  }
});
