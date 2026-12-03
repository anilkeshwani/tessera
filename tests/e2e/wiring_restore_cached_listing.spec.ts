import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// Workspace restore against a stale cached OPFS listing. The cached listing lacks a file written by
// another tab, so restore must keep that file's tab until the background walk has checked the
// listing, and close a tab for a file that is really gone only after that walk.

const FRESH = 'Behind/Fresh note.md';
const GONE = 'Gone/Missing note.md';

/** Holds the background walk of the vault root while sessionStorage has `gate-walk`, until `__releaseWalk()`. */
function gateWalk() {
  const proto = FileSystemDirectoryHandle.prototype as unknown as { entries: (this: FileSystemDirectoryHandle) => AsyncIterable<unknown> };
  const orig = proto.entries;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  (window as unknown as { __releaseWalk: () => void }).__releaseWalk = release;
  proto.entries = async function* (this: FileSystemDirectoryHandle) {
    const id = JSON.parse(localStorage.getItem('tessera:vaults') ?? '{}').lastOpenedId;
    if (sessionStorage.getItem('gate-walk') && this.name === id) await gate;
    yield* orig.call(this);
  };
}

async function boot(page: Page): Promise<void> {
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

const tabFiles = (page: Page) => page.evaluate(() => window.__tessera!.workspace.leaves().map((l) => l.viewState().file ?? null));

test('restore keeps tabs the cached listing lacks until the listing is verified', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'storage behavior, one browser is enough');
  await page.addInitScript(gateWalk);
  await page.goto(`${ORIGIN}/`);
  await boot(page);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  const known: string = await page.evaluate(() => window.__tessera!.vault.markdownFiles()[0].path);

  // Another tab writes a note; this tab's listing (and its persisted copy) never sees it.
  await page.evaluate(async (path) => {
    const id = JSON.parse(localStorage.getItem('tessera:vaults')!).lastOpenedId as string;
    let dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vaults')).getDirectoryHandle(id);
    const parts = path.split('/');
    for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
    const w = await (await dir.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
    await w.write('# Fresh note\n\nwritten-by-another-tab\n');
    await w.close();
  }, FRESH);

  await page.evaluate(
    async ([known, gone, fresh]) => {
      const ws = window.__tessera!.workspace;
      await ws.openFile(known);
      await ws.openFile(gone, { target: 'tab' });
      await ws.openFile(fresh, { target: 'tab' });
      // The impl flushes; the Workspace interface does not expose it.
      await (ws as unknown as { flush(): Promise<void> }).flush();
    },
    [known, GONE, FRESH] as const,
  );
  expect(await tabFiles(page)).toEqual([known, GONE, FRESH]);
  // The listing is persisted 400 ms after the last change.
  await page.waitForTimeout(1000);

  await page.evaluate(() => sessionStorage.setItem('gate-walk', '1'));
  await page.reload();
  await boot(page);

  // The walk is held: the vault answers from the stale cache, yet every tab survived the restore.
  expect(await page.evaluate((p) => window.__tessera!.vault.exists(p), FRESH)).toBe(false);
  expect(await tabFiles(page)).toEqual([known, GONE, FRESH]);
  await expect(page.locator('.cm-content', { hasText: 'written-by-another-tab' })).toBeVisible();

  await page.evaluate(() => (window as unknown as { __releaseWalk: () => void }).__releaseWalk());
  await expect.poll(() => page.evaluate((p) => window.__tessera!.vault.exists(p), FRESH)).toBe(true);
  // Only the tab whose file is really gone closes, once the walk has finished.
  await expect.poll(() => tabFiles(page)).toEqual([known, FRESH]);
  await expect(page.locator('.cm-content', { hasText: 'written-by-another-tab' })).toBeVisible();
});
