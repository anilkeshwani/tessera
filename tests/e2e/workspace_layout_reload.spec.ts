import { expect, test } from './harness';
import { activeFile, boot, seed } from './qa_helpers';

// The layout file is written 600 ms after a change, and the OPFS write that `pagehide` starts does
// not finish before the page goes away. A reload right after opening a note must still reopen it.

const PATH = 'Reload/Opened just before reload.md';

test('a note opened just before a reload is open after it', async ({ app: page }) => {
  await boot(page);
  await seed(page, { [PATH]: '# Opened just before reload\n\ntext' });
  // The reload starts in the same task as the open, so neither the debounce nor an async write can land.
  await page.evaluate(async (path) => {
    await window.__tessera!.workspace.openFile(path);
    location.reload();
  }, PATH);
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0);
  await expect.poll(() => activeFile(page)).toBe(PATH);
});

const restored = (page: import('@playwright/test').Page) => page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0);

/** Writes the layout file, then plants a stash of `time` holding a layout without the note. */
async function plantStash(page: import('@playwright/test').Page, time: 'before' | 'after') {
  await page.evaluate(async ({ path, time }) => {
    const app = window.__tessera! as unknown as { fs: { vaultId: string; kind: string }; workspace: { openFile(p: string): Promise<void>; flush(): Promise<void>; serialize(): Record<string, unknown> } };
    await app.workspace.openFile(path);
    await app.workspace.flush();
    const empty = { ...app.workspace.serialize(), leaves: {}, main: { type: 'group', id: 'g-stale', tabs: [], active: null } };
    const file = document.body.classList.contains('is-mobile') ? '.tessera/workspace-mobile.json' : '.tessera/workspace.json';
    const t = time === 'before' ? 1 : Date.now() + 60_000;
    localStorage.setItem(`tessera:layout-stash:${app.fs.kind}:${app.fs.vaultId}:${file}`, JSON.stringify({ t, v: empty }));
  }, { path: PATH, time });
}

test('a layout file written after the stash wins on restart', async ({ app: page }) => {
  await boot(page);
  await seed(page, { [PATH]: '# Opened just before reload\n\ntext' });
  await plantStash(page, 'before');
  await page.reload();
  await restored(page);
  await expect.poll(() => activeFile(page)).toBe(PATH);
});

test('a stash newer than the layout file wins on restart', async ({ app: page }) => {
  await boot(page);
  await seed(page, { [PATH]: '# Opened just before reload\n\ntext' });
  await plantStash(page, 'after');
  await page.reload();
  await restored(page);
  await expect.poll(() => activeFile(page)).toBe(null);
});

test('a stash is removed once a save of the layout lands', async ({ app: page }) => {
  await boot(page);
  await seed(page, { [PATH]: '# Opened just before reload\n\ntext' });
  await plantStash(page, 'after');
  await page.evaluate(async () => {
    const ws = window.__tessera!.workspace as unknown as { scheduleSave(): void; flush(): Promise<void> };
    ws.scheduleSave();
    await ws.flush();
  });
  expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tessera:layout-stash:')))).toEqual([]);
});

test('a truncated layout file still yields to a newer stash', async ({ app: page }) => {
  await boot(page);
  await seed(page, { [PATH]: '# Opened just before reload\n\ntext' });
  await plantStash(page, 'after');
  await page.evaluate(async () => {
    const app = window.__tessera! as unknown as { fs: { writeText(p: string, d: string): Promise<void> }; workspace: { dispose?: () => void } };
    await app.fs.writeText(document.body.classList.contains('is-mobile') ? '.tessera/workspace-mobile.json' : '.tessera/workspace.json', '{"version": 1, "ma');
    // Keep the old page from saving over the truncated file before the reload.
    (window as unknown as { __tessera: { workspace: { flush(): Promise<void> } } }).__tessera.workspace.flush = async () => {};
  });
  await page.reload();
  await restored(page);
  await expect.poll(() => activeFile(page)).toBe(null);
});
