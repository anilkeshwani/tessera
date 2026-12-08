import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, waitForWorkspace } from './electron_harness';

// Only a packaged app can register a link scheme with macOS. Run in the VM: TESSERA_VM_PACKAGED=1 zsh scripts/electron_tests_in_vm.sh packaged
const binary = process.env.TESSERA_APP_BINARY;
test.skip(!binary, 'set TESSERA_APP_BINARY to a packaged Tessera binary');

test('the packaged app follows obsidian:// links only while the setting is on', async () => {
  const dir = join(tempDir('packaged-links'), 'Clips');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'Home.md'), '# Home\n');
  const { app, page } = await launch({ vault: dir });
  try {
    await waitForWorkspace(page);
    const state = (on?: boolean) => page.evaluate((v) => window.tesseraNative!.obsidianLinks!(v), on);
    const isHandler = () => app.evaluate(({ app: a }) => a.isDefaultProtocolClient('obsidian'));
    const openLink = (url: string) => app.evaluate(({ app: a }, u) => void a.emit('open-url', { preventDefault() {} }, u), url);
    await app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { __boxes: string[] };
      g.__boxes = [];
      (dialog as unknown as { showMessageBox: (o: { detail?: string }) => Promise<{ response: number }> }).showMessageBox = async (o) => {
        g.__boxes.push(o.detail ?? '');
        return { response: 0 };
      };
    });
    const boxes = () => app.evaluate(() => (globalThis as unknown as { __boxes: string[] }).__boxes);

    // Off by default, whatever macOS decided when it first saw the app.
    expect(await state()).toEqual({ available: true, on: false });
    await openLink('obsidian://new?file=Blocked&content=x');
    await expect.poll(async () => (await boxes()).length).toBe(1);
    expect((await boxes())[0]).toContain('"Open Obsidian links in Tessera"');

    // The row in Settings turns it on.
    await page.evaluate(() => window.__tessera!.ui.openSettings('files'));
    const toggle = page.getByRole('switch', { name: 'Open Obsidian links in Tessera' });
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(await isHandler()).toBe(true);
    expect(await state()).toEqual({ available: true, on: true });
    await page.keyboard.press('Escape');

    // A clip: the text comes from the clipboard, read by the packaged app.
    await app.evaluate(({ clipboard }) => clipboard.writeText('clipped text'));
    await openLink('obsidian://new?file=Clip&clipboard&content=fallback');
    const question = page.locator('.dialog-body').last();
    await expect(question).toContainText('with 12 characters from the clipboard');
    await question.getByRole('button', { name: 'Create', exact: true }).click();
    await expect.poll(() => existsSync(join(dir, 'Clip.md')) && readFileSync(join(dir, 'Clip.md'), 'utf8')).toBe('clipped text');

    // Off again. With no other app that declares the scheme, as in the test VM, macOS keeps sending the
    // links here, so what counts is that Tessera does not follow them.
    expect(await state(false)).toEqual({ available: true, on: false });
    await openLink('obsidian://new?file=Blocked&content=x');
    await expect.poll(async () => (await boxes()).length).toBe(2);
    expect(existsSync(join(dir, 'Blocked.md'))).toBe(false);
  } finally {
    await app.close();
  }
});
