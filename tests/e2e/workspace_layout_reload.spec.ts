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

test('a layout file written after the stash wins on restart', async ({ app: page }) => {
  await boot(page);
  await seed(page, { [PATH]: '# Opened just before reload\n\ntext' });
  await page.evaluate(async (path) => {
    await window.__tessera!.workspace.openFile(path);
    await (window.__tessera!.workspace as unknown as { flush(): Promise<void> }).flush();
    // A stash from before that save, holding a layout without the note.
    const ws = window.__tessera!.workspace as unknown as { serialize(): Record<string, unknown> };
    const old = { ...ws.serialize(), leaves: {}, main: { type: 'group', id: 'g-stale', tabs: [], active: null } };
    for (const k of Object.keys(localStorage)) if (k.startsWith('tessera:layout-stash:')) localStorage.removeItem(k);
    localStorage.setItem(`tessera:layout-stash:${window.__tessera!.vault.cacheName}:${document.body.classList.contains('is-mobile') ? '.tessera/workspace-mobile.json' : '.tessera/workspace.json'}`, JSON.stringify({ t: 1, ws: old }));
  }, PATH);
  await page.reload();
  await page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0);
  await expect.poll(() => activeFile(page)).toBe(PATH);
});
