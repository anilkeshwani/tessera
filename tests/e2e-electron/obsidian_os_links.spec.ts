import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';

const NOTE = '---\ntitle: An article\nsource: https://example.com/a\n---\nBody of the clip.\n';

/** Hands the app a link the way macOS does when another app opens it. */
const openLink = (app: ElectronApplication, url: string) =>
  app.evaluate(({ app: a }, u) => void a.emit('open-url', { preventDefault() {} }, u), url);
const setClipboard = (app: ElectronApplication, text: string) => app.evaluate(({ clipboard }, t) => clipboard.writeText(t), text);

/** Replaces the native message box, which no test can click, and records what it was asked to show. */
async function stubMessageBox(app: ElectronApplication, response: number): Promise<void> {
  await app.evaluate(({ dialog }, r) => {
    const g = globalThis as unknown as { __boxes: { message?: string; detail?: string }[] };
    g.__boxes = [];
    (dialog as unknown as { showMessageBox: (o: { message?: string; detail?: string }) => Promise<{ response: number }> }).showMessageBox = async (o) => {
      g.__boxes.push({ message: o.message, detail: o.detail });
      return { response: r };
    };
  }, response);
}
const boxes = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __boxes: { message?: string; detail?: string }[] }).__boxes);

const confirmDialog = (page: Page) => page.locator('.dialog-body');
const answer = (page: Page, label: string) => confirmDialog(page).getByRole('button', { name: label, exact: true }).click();

/** Stands in for the setting, which only the packaged app can turn on. */
const ALLOWED = { TESSERA_TEST_OBSIDIAN_LINKS: '1' };

function vault(prefix: string): string {
  const dir = join(tempDir(prefix), 'Clip vault');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'Home.md'), '# Home\n');
  return dir;
}

test.describe('obsidian:// links from other apps', () => {
  let l: Launched;
  let dir: string;

  test.beforeEach(async () => {
    dir = vault('os-links');
    l = await launch({ vault: dir, env: ALLOWED });
    await waitForWorkspace(l.page);
  });
  test.afterEach(async () => {
    await l.app.close();
  });

  test('a Web Clipper link creates the note from the clipboard after one question', async () => {
    await setClipboard(l.app, NOTE);
    await openLink(l.app, `obsidian://new?file=${encodeURIComponent('Clippings/An article')}&vault=${encodeURIComponent(basename(dir))}&clipboard&content=${encodeURIComponent('Could not read the clipboard')}`);
    await expect(confirmDialog(l.page)).toContainText(`in the vault "Clip vault" with ${NOTE.length} characters from the clipboard`);
    // Enter must decline: the question was not started by the user.
    await expect(confirmDialog(l.page).getByRole('button', { name: 'Cancel' })).toBeFocused();
    expect(existsSync(join(dir, 'Clippings/An article.md'))).toBe(false);
    await answer(l.page, 'Create');
    await expect.poll(() => existsSync(join(dir, 'Clippings/An article.md')) && readFileSync(join(dir, 'Clippings/An article.md'), 'utf8')).toBe(NOTE);
    await expect.poll(() => l.page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Clippings/An article.md');
  });

  test('declining leaves the vault unchanged', async () => {
    await openLink(l.app, 'obsidian://new?file=Declined&content=text');
    await answer(l.page, 'Cancel');
    await openLink(l.app, 'obsidian://new?file=Home&overwrite=true&content=gone');
    await expect(confirmDialog(l.page)).toContainText('overwrite the note "Home.md"');
    await answer(l.page, 'Cancel');
    await l.page.waitForTimeout(500);
    expect(existsSync(join(dir, 'Declined.md'))).toBe(false);
    expect(readFileSync(join(dir, 'Home.md'), 'utf8')).toBe('# Home\n');
  });

  test('append, prepend and a silent link write to an existing note', async () => {
    writeFileSync(join(dir, 'Log.md'), '---\ntags: [log]\n---\nfirst\n');
    await expect.poll(() => l.page.evaluate(() => window.__tessera!.vault.exists('Log.md'))).toBe(true);
    await openLink(l.app, 'obsidian://new?file=Log&append=true&silent=true&content=last');
    await answer(l.page, 'Append to');
    await expect.poll(() => readFileSync(join(dir, 'Log.md'), 'utf8')).toBe('---\ntags: [log]\n---\nfirst\nlast');
    await openLink(l.app, 'obsidian://new?file=Log&prepend=true&silent=true&content=top');
    await answer(l.page, 'Prepend to');
    await expect.poll(() => readFileSync(join(dir, 'Log.md'), 'utf8')).toBe('---\ntags: [log]\n---\ntop\nfirst\nlast');
    expect(await l.page.evaluate(() => window.__tessera!.workspace.activeFile())).not.toBe('Log.md');
  });

  test('a link that names no vault goes to the open vault, and open and search need no question', async () => {
    await openLink(l.app, 'obsidian://open?file=Home');
    await expect.poll(() => l.page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Home.md');
    await openLink(l.app, 'obsidian://search?query=Home');
    await expect(l.page.locator('.sr-input-field')).toHaveValue('Home');
    await expect(confirmDialog(l.page)).toHaveCount(0);
  });

  test('an absolute path opens the note in the vault that contains it', async () => {
    writeFileSync(join(dir, 'Deep.md'), 'deep');
    await expect.poll(() => l.page.evaluate(() => window.__tessera!.vault.exists('Deep.md'))).toBe(true);
    await openLink(l.app, `obsidian://${encodeURI(join(dir, 'Deep.md'))}`);
    await expect.poll(() => l.page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Deep.md');
  });

  test('a link for a vault Tessera does not have says so and writes nothing', async () => {
    await stubMessageBox(l.app, 0);
    await openLink(l.app, 'obsidian://new?vault=Nowhere&file=X&content=x');
    await expect.poll(() => boxes(l.app)).toEqual([{ message: 'Tessera could not follow the link', detail: 'Tessera has no vault named "Nowhere".' }]);
    await l.page.waitForTimeout(300);
    await expect(confirmDialog(l.page)).toHaveCount(0);
    expect(existsSync(join(dir, 'X.md'))).toBe(false);
  });

  test('a link that arrives while the window loads is not lost', async () => {
    await l.page.reload();
    // Sent before the page has asked for its links.
    await openLink(l.app, 'obsidian://new?file=Early&content=early');
    await waitForWorkspace(l.page);
    await answer(l.page, 'Create');
    await expect.poll(() => existsSync(join(dir, 'Early.md'))).toBe(true);
    // And links keep arriving after the reload.
    await openLink(l.app, 'obsidian://new?file=Later&content=later');
    await answer(l.page, 'Create');
    await expect.poll(() => existsSync(join(dir, 'Later.md'))).toBe(true);
  });

  test('a second link is refused while the first waits for its answer', async () => {
    await openLink(l.app, 'obsidian://new?file=One&content=1');
    await expect(confirmDialog(l.page)).toContainText('"One.md"');
    await openLink(l.app, 'obsidian://new?file=Two&content=2');
    await expect(l.page.getByText('Another link is waiting for your answer.')).toBeVisible();
    await expect(confirmDialog(l.page)).toHaveCount(1);
    await l.page.keyboard.press('Enter');
    await expect(confirmDialog(l.page)).toHaveCount(0);
    await l.page.waitForTimeout(300);
    expect(existsSync(join(dir, 'One.md'))).toBe(false);
    expect(existsSync(join(dir, 'Two.md'))).toBe(false);
  });
});

test('without the setting an obsidian:// link is not followed, and tessera:// links still are', async () => {
  const dir = vault('os-links-off');
  const l = await launch({ vault: dir });
  try {
    await waitForWorkspace(l.page);
    expect(await l.page.evaluate(() => window.tesseraNative!.obsidianLinks!(true))).toEqual({ available: false, on: false });
    await stubMessageBox(l.app, 0);
    await openLink(l.app, 'obsidian://new?file=Blocked&content=x');
    await openLink(l.app, 'obsidian://open?file=Home');
    await expect.poll(async () => (await boxes(l.app)).length).toBe(2);
    expect((await boxes(l.app))[0].detail).toContain('"Open Obsidian links in Tessera"');
    await l.page.waitForTimeout(300);
    await expect(confirmDialog(l.page)).toHaveCount(0);
    expect(await l.page.evaluate(() => window.__tessera!.workspace.activeFile())).not.toBe('Home.md');
    await openLink(l.app, 'tessera://new?file=Allowed&content=x');
    await answer(l.page, 'Create');
    await expect.poll(() => existsSync(join(dir, 'Allowed.md'))).toBe(true);
    expect(existsSync(join(dir, 'Blocked.md'))).toBe(false);
  } finally {
    await l.app.close();
  }
});

test('a link for a vault with no window opens the vault and then asks', async () => {
  const first = vault('os-links-a');
  const second = join(tempDir('os-links-b'), 'Second');
  mkdirSync(second, { recursive: true });
  const userData = tempDir('userdata');
  writeFileSync(join(userData, 'vaults.json'), JSON.stringify({ vaults: [{ id: 'second-id', name: 'Second', path: second, lastOpened: 1 }], lastOpenedId: null }));
  const l = await launch({ vault: first, userData, env: ALLOWED });
  try {
    await waitForWorkspace(l.page);
    const opened = l.app.waitForEvent('window');
    await openLink(l.app, 'obsidian://new?vault=Second&file=Inbox%2FClip&content=from%20a%20link');
    const page = await opened;
    await waitForWorkspace(page);
    await expect(confirmDialog(page)).toContainText('create the note "Inbox/Clip.md"');
    await answer(page, 'Create');
    await expect.poll(() => existsSync(join(second, 'Inbox/Clip.md')) && readFileSync(join(second, 'Inbox/Clip.md'), 'utf8')).toBe('from a link');
    expect(existsSync(join(first, 'Inbox'))).toBe(false);
  } finally {
    await l.app.close();
  }
});
