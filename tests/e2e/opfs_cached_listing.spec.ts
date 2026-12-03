import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// The OPFS adapter answers the first listing from the last known one and checks it in the background.
// Changes made behind the adapter must still reach the vault, after a reopen and after a reload.

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

/** Writes or deletes a file in the open vault's OPFS directory without going through the app. */
function behind(page: Page, op: 'write' | 'delete', path: string, text = '') {
  return page.evaluate(
    async ({ op, path, text }) => {
      const id = JSON.parse(localStorage.getItem('tessera:vaults')!).lastOpenedId as string;
      let dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vaults')).getDirectoryHandle(id);
      const parts = path.split('/');
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      const name = parts[parts.length - 1];
      if (op === 'delete') return dir.removeEntry(name);
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await w.write(text);
      await w.close();
    },
    { op, path, text },
  );
}

const exists = (page: Page, path: string) => page.evaluate((p) => window.__tessera?.vault.exists(p) ?? false, path);

test('files changed behind the adapter appear after reopen and reload', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'storage behavior, one browser is enough');
  await boot(page);
  const victim: string = await page.evaluate(() => window.__tessera!.vault.markdownFiles()[0].path);
  await behind(page, 'write', 'Outside/Behind.md', '# Behind\n\nWritten by another tab. [[Behind target]]\n');
  await behind(page, 'delete', victim);

  await page.evaluate(() => window.__tesseraReopen!());
  await page.waitForFunction(() => !!window.__tessera);
  await expect.poll(() => exists(page, 'Outside/Behind.md')).toBe(true);
  await expect.poll(() => exists(page, victim)).toBe(false);
  await expect
    .poll(() => page.evaluate(() => window.__tessera!.metadata.getCache('Outside/Behind.md')?.links.map((l) => l.path) ?? []))
    .toEqual(['Behind target']);

  await behind(page, 'write', 'Second.md', 'second');
  await page.reload();
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await expect.poll(() => exists(page, 'Second.md')).toBe(true);
  await expect.poll(() => exists(page, 'Outside/Behind.md')).toBe(true);
});
