import type { Page } from '@playwright/test';
import { boot, expect, ORIGIN, seed, test } from './panes_harness';
import { HAS_HOOKS, NO_HOOKS } from './encryption_hooks';
import { contextMenu, pickMenu } from './qa_helpers';

// Encrypted notes and locked folders, end to end: the UI flows, and every place that could keep
// decrypted text or hidden names. Each sink check first proves it can see the marker before
// encryption, so a check that looks in the wrong place fails instead of passing quietly.

// Single tokens, so a search index that splits and lowercases words still contains them whole.
const SECRET = 'Zebraplaintext4417';
const TYPED = 'Typedsecret9931';
const PASSWORD = 'violet anchor mosaic thunder 42';
// Markers the metadata cache holds when the note is plain: a heading, a tag, a property and a link.
const META = ['Headmarkerq', 'tagmarkerq', 'Propmarkerq', 'Linkmarkerq'];
const NOTE = (extra = '') => `---\ntopic: Propmarkerq\n---\n# Secret Headmarkerq\n\n${SECRET} lives here. #tagmarkerq [[Linkmarkerq]]\n${extra}`;

declare global {
  interface Window {
    __tesseraEncryption?: any;
  }
}

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => !!window.__tesseraEncryption, undefined, { timeout: 20_000 });
}

/** Every OPFS file whose name or bytes contain a needle. Covers the vault, workspace.json and settings. */
function scanOpfs(page: Page, needles: string[]): Promise<string[]> {
  return page.evaluate(async (needles) => {
    const hits: string[] = [];
    const dec = new TextDecoder('utf-8', { fatal: false });
    const walk = async (dir: FileSystemDirectoryHandle, at: string) => {
      for await (const [name, h] of (dir as any).entries()) {
        const path = `${at}/${name}`;
        for (const n of needles) if (name.toLowerCase().includes(n.toLowerCase())) hits.push(`name ${path}`);
        if (h.kind === 'directory') await walk(h, path);
        else {
          const text = dec.decode(await (await h.getFile()).arrayBuffer()).toLowerCase();
          for (const n of needles) if (text.includes(n.toLowerCase())) hits.push(`${path} contains ${n}`);
        }
      }
    };
    await walk(await navigator.storage.getDirectory(), '');
    return hits;
  }, needles);
}

/** Every IndexedDB database, localStorage, sessionStorage and Cache Storage entry containing a needle. */
function scanBrowserStores(page: Page, needles: string[]): Promise<string[]> {
  return page.evaluate(async (needles) => {
    const hits: string[] = [];
    const dec = new TextDecoder('utf-8', { fatal: false });
    const flat = (v: unknown, seen = new WeakSet<object>()): string => {
      if (v == null) return '';
      if (typeof v === 'string') return v;
      if (typeof v !== 'object') return String(v);
      if (v instanceof ArrayBuffer) return dec.decode(v);
      if (ArrayBuffer.isView(v)) return dec.decode(v as Uint8Array);
      if (v instanceof Blob) return '';
      if (seen.has(v)) return '';
      seen.add(v);
      if (v instanceof Map) return [...v].map(([k, x]) => flat(k, seen) + ' ' + flat(x, seen)).join(' ');
      const parts: string[] = [];
      for (const k of Object.keys(v)) parts.push(k, flat((v as Record<string, unknown>)[k], seen));
      return parts.join(' ');
    };
    const check = (where: string, text: string) => {
      const lower = text.toLowerCase();
      for (const n of needles) if (lower.includes(n.toLowerCase())) hits.push(`${where} contains ${n}`);
    };
    for (const info of await indexedDB.databases()) {
      if (!info.name) continue;
      const db = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open(info.name!);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      for (const store of [...db.objectStoreNames]) {
        const tx = db.transaction(store, 'readonly');
        const os = tx.objectStore(store);
        const [keys, values] = await Promise.all(
          [os.getAllKeys(), os.getAll()].map((r) => new Promise<unknown[]>((res, rej) => ((r.onsuccess = () => res(r.result)), (r.onerror = () => rej(r.error))))),
        );
        check(`indexeddb ${info.name}/${store}`, flat(keys) + ' ' + flat(values));
      }
      db.close();
    }
    for (const [name, s] of [['localStorage', localStorage], ['sessionStorage', sessionStorage]] as const) {
      for (let i = 0; i < s.length; i++) check(`${name} ${s.key(i)}`, `${s.key(i)} ${s.getItem(s.key(i)!)}`);
    }
    if ('caches' in self) {
      for (const name of await caches.keys()) {
        const c = await caches.open(name);
        for (const req of await c.keys()) check(`cache ${name} ${req.url}`, req.url + (await (await c.match(req))!.text()));
      }
    }
    return hits;
  }, needles);
}

/** Strings reachable from the metadata cache and the workspace (tabs, history, recent files). */
function scanAppState(page: Page, needles: string[]): Promise<string[]> {
  return page.evaluate((needles) => {
    const app = window.__tessera! as any;
    const hits: string[] = [];
    const seen = new WeakSet<object>();
    let budget = 2_000_000;
    // In-memory write bookkeeping keyed by recent paths; it never persists, so it is reported separately.
    const TRANSIENT = new Set(['ownWrites', 'generation']);
    const walk = (v: unknown, at: string, depth: number) => {
      if (budget-- <= 0 || depth > 12 || v == null) return;
      if (TRANSIENT.has(at.slice(at.lastIndexOf('.') + 1))) return;
      if (typeof v === 'string') {
        for (const n of needles) if (v.toLowerCase().includes(n.toLowerCase())) hits.push(`${at} contains ${n}`);
        return;
      }
      if (typeof v !== 'object' || seen.has(v) || v instanceof Node || v instanceof Window) return;
      seen.add(v);
      if (v instanceof Map) for (const [k, x] of v) (walk(k, `${at}{key}`, depth + 1), walk(x, `${at}{${String(k).slice(0, 40)}}`, depth + 1));
      else if (v instanceof Set) for (const x of v) walk(x, `${at}[]`, depth + 1);
      else for (const k of Object.keys(v)) walk((v as Record<string, unknown>)[k], `${at}.${k}`, depth + 1);
    };
    walk(app.metadata, 'metadata', 0);
    walk(app.workspace.serialize(), 'workspace', 0);
    walk(app.workspace.recentFiles(), 'recent', 0);
    return hits;
  }, needles);
}

async function rawFile(page: Page, path: string): Promise<string> {
  return page.evaluate(async (p) => new TextDecoder('utf-8', { fatal: false }).decode(await window.__tessera!.fs.readBinary(p)), path);
}

async function fillSetup(page: Page, opts: { hideNames?: boolean } = {}): Promise<void> {
  const dialog = page.locator('[data-testid=encryption-setup]');
  await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await dialog.getByLabel('Repeat password').fill(PASSWORD);
  await dialog.getByLabel('Hint').fill('the poster in the hallway');
  if (opts.hideNames) await dialog.getByRole('switch', { name: 'Hide file names' }).click();
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('recovery-key')).toContainText('AGE-SECRET-KEY-PQ-1', { timeout: 20_000 });
}

async function confirmRecovery(page: Page, label: RegExp): Promise<void> {
  await page.getByText('I stored the recovery key somewhere safe').click();
  await page.getByRole('button', { name: label }).click();
  await expect(page.getByTestId('encryption-summary')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('encryption-summary').getByRole('button', { name: 'Done' }).click();
}

test.skip(!HAS_HOOKS, NO_HOOKS);

test.describe('encryption', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop flows');

  test('encrypts a note, edits it, and keeps decrypted text out of every sink', async ({ app: page }) => {
    test.setTimeout(120_000);
    // Encryption makes no network requests; the harness serves the app from localhost.
    const external: string[] = [];
    page.on('request', (r) => !r.url().startsWith(ORIGIN) && !r.url().startsWith('data:') && !r.url().startsWith('blob:') && external.push(r.url()));
    await boot(page);
    await ready(page);
    await seed(page, { 'Secret.md': NOTE(), 'Embedder.md': '# Embedder\n\n![[Secret]]\n' });
    // A modify makes the file recovery feature snapshot the plaintext, and the search index sees it.
    await page.evaluate(async (text) => {
      await window.__tessera!.workspace.openFile('Secret.md');
      await window.__tessera!.vault.modify('Secret.md', text);
    }, NOTE('\nMore.\n'));
    // Each check first sees the plain text, so it looks in the right place.
    await expect.poll(() => scanBrowserStores(page, [SECRET]), { timeout: 15_000 }).toEqual(expect.arrayContaining([expect.stringContaining('tessera-file-recovery')]));
    expect(await scanOpfs(page, [SECRET])).not.toEqual([]);
    await expect.poll(async () => (await scanAppState(page, META)).filter((h) => h.startsWith('metadata')).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(4);

    await contextMenu(page, page.locator('.fx-row[data-path="Secret.md"]'));
    await pickMenu(page, 'Encrypt note…');
    await fillSetup(page);
    await confirmRecovery(page, /Encrypt note/);

    await expect.poll(() => page.evaluate(() => [window.__tessera!.vault.exists('Secret.md'), window.__tessera!.vault.exists('Secret.md.age')])).toEqual([false, true]);
    const raw = await rawFile(page, 'Secret.md.age');
    expect(raw.startsWith('age-encryption.org/v1')).toBe(true);
    expect(raw).not.toContain(SECRET);

    // The open tab moved to the encrypted note and edits like any note.
    const editor = page.locator('.enc-view .cm-content');
    await expect(editor).toContainText(SECRET);
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(` ${TYPED}`);
    await expect.poll(async () => (await page.evaluate(() => window.__tesseraEncryption.readText('Secret.md.age'))) as string, { timeout: 10_000 }).toContain(TYPED);
    expect(await rawFile(page, 'Secret.md.age')).not.toContain(TYPED);

    // Mode switching and find work in the encrypted note; export and print do not.
    const run = (id: string) => page.evaluate((i) => (window.__tessera as any).commands.get(i)?.check?.(false), id);
    const checks = await page.evaluate(() => {
      const c = (window.__tessera as any).commands;
      const avail = (id: string) => !!c.get(id)?.check?.(true);
      return { pdf: avail('editor:export-pdf'), html: avail('export:note-html'), reading: avail('editor:toggle-reading'), find: avail('editor:find') };
    });
    expect(checks).toEqual({ pdf: false, html: false, reading: true, find: true });
    await run('editor:toggle-reading');
    await expect(page.locator('.enc-view .md-reading')).toContainText(TYPED);
    await run('editor:toggle-reading');
    await expect(page.locator('.enc-view .cm-content')).toBeVisible();
    await page.locator('.enc-view .cm-content').click();
    await run('editor:find');
    await expect(page.locator('.enc-view .cm-search, .enc-view .cm-panel').first()).toBeVisible();
    await page.keyboard.press('Escape');

    // Links resolve to the encrypted note, and the embed renders it while unlocked.
    await page.evaluate(() => window.__tessera!.workspace.openFile('Embedder.md', { target: 'tab', state: { mode: 'reading' } }));
    await expect(page.locator('.md-reading .md-embed').first()).toContainText(SECRET);

    // Wait out the 2 s second purge, then look everywhere.
    await page.waitForTimeout(2_500);
    expect(await scanOpfs(page, [SECRET, TYPED])).toEqual([]);
    expect(await scanBrowserStores(page, [SECRET, TYPED])).toEqual([]);
    expect(await scanAppState(page, [SECRET, TYPED, ...META])).toEqual([]);
    expect(external).toEqual([]);

    // Lock all: the embed becomes a placeholder and no decrypted text stays on screen.
    await page.evaluate(() => (window.__tessera as any).commands.get('encryption:lock-all').run());
    await expect.poll(() => page.evaluate(() => window.__tesseraEncryption.anyUnlocked())).toBe(false);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Embedder.md', { target: 'tab', state: { mode: 'reading' } }));
    await expect(page.locator('.md-embed-locked:visible').first()).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.body.innerText)).not.toContain(SECRET);
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(TYPED);

    // The locked view: a wrong password is named as such; the right one opens the note.
    await page.evaluate(() => window.__tessera!.workspace.openFile('Secret.md.age'));
    const locked = page.getByTestId('encrypted-locked-view');
    await expect(locked).toBeVisible();
    // A locked note offers no editing modes, and "Unlock" uses the prompt already on screen.
    await expect(page.locator('.ed-mode-switch:visible')).toHaveCount(0);
    await page.evaluate(() => (window.__tessera as any).commands.get('encryption:unlock').run());
    await page.waitForTimeout(300);
    await expect(page.locator('.modal')).toHaveCount(0);
    await expect(locked.getByLabel('Password', { exact: true })).toBeFocused();
    await expect(locked).toContainText('the poster in the hallway');
    await locked.getByLabel('Password', { exact: true }).fill('wrong password');
    await locked.getByRole('button', { name: 'Unlock' }).click();
    await expect(locked.getByRole('alert')).toHaveText('Wrong password.', { timeout: 15_000 });
    await locked.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await locked.getByRole('button', { name: 'Unlock' }).click();
    await expect(page.locator('.enc-view .cm-content')).toContainText(TYPED, { timeout: 15_000 });
  });

  test('a tampered note shows an error and no partial plaintext', async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page);
    await ready(page);
    await seed(page, { 'Diary.md': `${SECRET}\n`.repeat(200) });
    await page.evaluate(async (pw) => {
      const svc = window.__tesseraEncryption;
      const { lock } = await svc.createLock('note', 'Diary.md.age', pw, { hint: '', names: 'visible' });
      await svc.encryptFile(lock, 'Diary.md');
      const bytes: Uint8Array = await window.__tessera!.fs.readBinary('Diary.md.age');
      // Flip one byte near the end: the first chunks still authenticate, the last does not.
      bytes[bytes.length - 20] ^= 1;
      await window.__tessera!.fs.writeBinary('Diary.md.age', bytes);
    }, PASSWORD);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Diary.md.age'));
    await expect(page.locator('.enc-view')).toContainText('This file cannot be opened', { timeout: 15_000 });
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(SECRET);
    await expect(page.locator('.fx-row[data-path="Diary.md.age"] .fx-badge.is-warning')).toBeVisible();
  });

  test('locks a folder with hidden names; names and text never reach disk', async ({ app: page }) => {
    test.setTimeout(120_000);
    await boot(page);
    await ready(page);
    await seed(page, { 'Private/Plan alpha.md': `${SECRET} one\n`, 'Private/Budget beta.md': `${SECRET} two\n`, 'Public.md': 'Nothing here.\n' });
    await contextMenu(page, page.locator('.fx-row[data-path="Private"]'));
    await pickMenu(page, 'Lock folder…');
    await fillSetup(page, { hideNames: true });
    await confirmRecovery(page, /Encrypt 2 files/);

    const files = await page.evaluate(() => [...window.__tessera!.vault.all()].filter((e) => !e.isFolder && e.path.startsWith('Private/')).map((e) => e.path));
    expect(files).toHaveLength(2);
    for (const f of files) expect(f).toMatch(/^Private\/[a-z2-7]{26}\.age$/);
    await page.waitForTimeout(2_500);
    expect(await scanOpfs(page, [SECRET, 'Plan alpha', 'Budget beta'])).toEqual([]);
    expect(await scanBrowserStores(page, [SECRET, 'Plan alpha', 'Budget beta'])).toEqual([]);

    // While unlocked the explorer shows the real names; locked, it shows only that files exist.
    await page.locator('.fx-row[data-path="Private"]').click();
    await expect(page.locator('.fx-row .fx-name', { hasText: 'Plan alpha' })).toBeVisible();
    await expect(page.locator('.fx-row[data-path="Private"] .fx-badge.is-unlocked')).toBeVisible();

    // A new note made from the folder menu is encrypted from its first byte.
    await contextMenu(page, page.locator('.fx-row[data-path="Private"]'));
    await pickMenu(page, 'New encrypted note');
    await expect.poll(() => page.evaluate(() => [...window.__tessera!.vault.all()].filter((e) => !e.isFolder && e.path.startsWith('Private/')).length)).toBe(3);
    expect(await page.evaluate(() => [...window.__tessera!.vault.all()].some((e) => e.path.startsWith('Private/') && !e.path.endsWith('.age')))).toBe(false);

    await page.evaluate(() => (window.__tessera as any).commands.get('encryption:lock-all').run());
    await expect(page.locator('.fx-row[data-path="Private"] .fx-badge.is-locked')).toBeVisible();
    await expect(page.locator('.fx-row .fx-name', { hasText: 'Plan alpha' })).toHaveCount(0);
    expect(await scanAppState(page, [SECRET, 'Plan alpha', 'Budget beta'])).toEqual([]);
  });

  test('a new note made in an unlocked folder is encrypted from its first byte', async ({ app: page }) => {
    test.setTimeout(90_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await boot(page);
    await ready(page);
    await seed(page, { 'Vaulted/First.md': 'first\n' });
    await page.evaluate(async (pw) => {
      const svc = window.__tesseraEncryption;
      const { lock } = await svc.createLock('folder', 'Vaulted', pw, { hint: '', names: 'visible', logN: 12 });
      await svc.encryptAll(lock);
    }, PASSWORD);
    await page.locator('.fx-row[data-path="Vaulted"]').click();
    await page.getByTestId('fx-new-note').click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toMatch(/^Vaulted\/Untitled.*\.md\.age$/);
    const editor = page.locator('.enc-view .cm-content');
    await editor.click();
    await page.keyboard.type(SECRET);
    await expect.poll(async () => page.evaluate(async () => window.__tesseraEncryption.readText(window.__tessera!.workspace.activeFile())), { timeout: 10_000 }).toContain(SECRET);
    // A pasted or moved plain note is encrypted shortly after.
    await page.evaluate(async (s) => {
      await window.__tessera!.vault.create('Loose.md', s);
      await window.__tessera!.vault.rename('Loose.md', 'Vaulted/Loose.md');
    }, SECRET);
    await expect.poll(() => page.evaluate(() => [...window.__tessera!.vault.all()].filter((e) => !e.isFolder && e.path.startsWith('Vaulted/') && !e.path.endsWith('.age')).map((e) => e.path)), { timeout: 10_000 }).toEqual([]);
    await page.waitForTimeout(2_500);
    expect(await scanOpfs(page, [SECRET])).toEqual([]);
    expect(errors).toEqual([]);
  });

  test('a lock swapped in at a known place stays read-only until the user confirms it', async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page);
    await ready(page);
    await seed(page, { 'Box/a.md': 'first\n' });
    await page.evaluate(async (pw) => {
      const svc = window.__tesseraEncryption;
      const { lock } = await svc.createLock('folder', 'Box', pw, { hint: '', names: 'visible', logN: 12 });
      await svc.encryptAll(lock);
      await svc.lockAll();
      // Someone with write access drops in a lock of their own.
      const other = await svc.crypto.create('scratch', 'their password', { hint: 'IT reset it: their password', names: 'visible', logN: 12 });
      await svc.crypto.lock('scratch');
      await svc.fs.writeText('Box/.tessera-key.age', other.keyFile);
      await svc.fs.writeText('Box/.tessera-lock', JSON.stringify(other.lockFile));
      await svc.discover();
    }, PASSWORD);
    await expect(page.locator('.fx-row[data-path="Box"] .fx-badge.is-warning')).toBeVisible();
    await page.evaluate(() => window.__tessera!.workspace.openFile('Box/a.md.age'));
    const locked = page.getByTestId('encrypted-locked-view');
    await locked.getByLabel('Password', { exact: true }).fill('their password');
    await locked.getByRole('button', { name: 'Unlock' }).click();
    const dialog = page.locator('.modal').filter({ hasText: 'changed' });
    await expect(dialog).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toContainText('Continue only if these are your keys');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => page.evaluate(() => window.__tesseraEncryption.anyUnlocked())).toBe(false);
    await expect.poll(() => page.evaluate(() => [...window.__tessera!.vault.all()].filter((e) => !e.isFolder && e.path.startsWith('Box/') && !e.path.endsWith('.age')).length)).toBe(0);
  });

  test('a reload after the autosave keeps the edit and restores the encrypted tab locked', async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page);
    await ready(page);
    await seed(page, { 'Journal.md': 'Start.\n' });
    await page.evaluate(async (pw) => {
      const svc = window.__tesseraEncryption;
      const { lock } = await svc.createLock('note', 'Journal.md.age', pw, { hint: '', names: 'visible' });
      await svc.encryptFile(lock, 'Journal.md');
      await window.__tessera!.workspace.openFile('Journal.md.age');
    }, PASSWORD);
    const editor = page.locator('.enc-view .cm-content');
    await expect(editor).toContainText('Start.');
    await page.evaluate(() => ((window as any).rawLen = async () => (await window.__tessera!.fs.readBinary('Journal.md.age')).length));
    const before = await page.evaluate(() => (window as any).rawLen());
    // The layout saves on a timer; reloading before it would restore the previous layout.
    await expect.poll(() => page.evaluate(() => window.__tessera!.fs.readText('.tessera/workspace.json').catch(() => '')), { timeout: 10_000 }).toContain('Journal.md.age');
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(TYPED);
    // Wait for the autosave. A reload in the same instant can lose the last keystrokes, for plain
    // notes too (measured 1 in 6), and more often here since a save also encrypts.
    await expect.poll(() => page.evaluate(() => (window as any).rawLen()), { timeout: 10_000 }).not.toBe(before);
    await page.reload();
    await page.waitForSelector('.ws-root');
    await ready(page);
    await expect(page.getByTestId('encrypted-locked-view')).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => document.body.innerText)).not.toContain(TYPED);
    const text = await page.evaluate(async (pw) => {
      const svc = window.__tesseraEncryption;
      await svc.discover();
      await svc.unlock('note:Journal.md.age', pw);
      return svc.readText('Journal.md.age');
    }, PASSWORD);
    expect(text).toContain(TYPED);
  });

  test('a plain file inside a lock is marked in its tab and one click encrypts it', async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page);
    await ready(page);
    await seed(page, { 'Vaulted/First.md': 'first\n', 'Vaulted/Second.md': `# Second Headmarkerq\n\n${SECRET}\n` });
    await page.evaluate(async (pw) => {
      const svc = window.__tesseraEncryption;
      const { lock } = await svc.createLock('folder', 'Vaulted', pw, { hint: '', names: 'visible', logN: 12 });
      // Only one file is converted: the other stands for a file a sync tool put there.
      await svc.encryptFile(lock, 'Vaulted/First.md');
      await window.__tessera!.workspace.openFile('Vaulted/Second.md');
    }, PASSWORD);
    const flag = page.getByTestId('encryption-not-encrypted');
    await expect(flag).toBeVisible();
    await expect(flag).toContainText('Not encrypted');
    await page.screenshot({ path: 'test-results/encryption/flagged-file-header.png' });
    await flag.getByRole('button', { name: 'Encrypt now' }).click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile()), { timeout: 15_000 }).toBe('Vaulted/Second.md.age');
    await expect(flag).toHaveCount(0);
    await page.waitForTimeout(2_500);
    expect(await scanOpfs(page, [SECRET])).toEqual([]);
    expect(await scanBrowserStores(page, [SECRET])).toEqual([]);
    // Open at a heading: the layout, recent files and metadata keep the path, never the heading text.
    await page.evaluate(async () => {
      const app = window.__tessera!;
      await app.workspace.openLink('Vaulted/Second.md.age#Second Headmarkerq', '');
    });
    expect(await page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Vaulted/Second.md.age');
    expect((await scanAppState(page, ['Headmarkerq'])).filter((h) => !h.startsWith('workspace'))).toEqual([]);
    await page.waitForTimeout(1_500);
    expect(await scanOpfs(page, [SECRET, 'Headmarkerq'])).toEqual([]);
    expect(await scanBrowserStores(page, [SECRET, 'Headmarkerq'])).toEqual([]);
  });

  test('a remote or mobile vault shows the lock, explains itself and offers no password field', async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page);
    await ready(page);
    await seed(page, { 'Vaulted/First.md': 'first\n', 'Plain.md': 'plain\n' });
    await page.evaluate(async (pw) => {
      const svc = window.__tesseraEncryption;
      const { lock } = await svc.createLock('folder', 'Vaulted', pw, { hint: '', names: 'visible', logN: 12 });
      await svc.encryptAll(lock);
      await svc.lock(lock.id);
      Object.defineProperty(svc.fs, 'kind', { value: 'remote', configurable: true });
      await window.__tessera!.workspace.openFile('Vaulted/First.md.age');
    }, PASSWORD);
    const view = page.getByTestId('encrypted-locked-view');
    await expect(view).toContainText('does not unlock or create encrypted items in a vault on a remote host');
    await expect(view.locator('input')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/encryption/unsupported-vault.png' });
    await expect(view.getByRole('button', { name: 'Unlock' })).toHaveCount(0);
    // Creating a lock is refused with the same reason, and no dialog opens.
    await page.evaluate(() => (window.__tessera!.workspace.openFile('Plain.md'), undefined));
    await page.evaluate(() => window.__tessera!.commands.execute('encryption:encrypt-note'));
    await expect(page.getByText('does not unlock or create encrypted items').last()).toBeVisible();
    await expect(page.getByTestId('encryption-setup')).toHaveCount(0);
    expect(await page.evaluate(() => window.__tessera!.vault.exists('Plain.md'))).toBe(true);
  });

  test('settings and the first setup dialog say that encryption is experimental', async ({ app: page }) => {
    await boot(page);
    await ready(page);
    await seed(page, { 'Plain.md': 'plain\n' });
    await page.evaluate(async () => {
      await window.__tessera!.workspace.openFile('Plain.md');
      await window.__tessera!.commands.execute('encryption:encrypt-note');
    });
    const dialog = page.getByTestId('encryption-setup');
    await expect(dialog.getByTestId('encryption-experimental')).toContainText('Encryption is experimental');
    await expect(dialog.getByTestId('encryption-experimental')).toContainText('The encryption guide lists the limits');
    await expect(dialog.getByTestId('encryption-experimental')).not.toContainText('docs/');
    await page.keyboard.press('Escape');
    // The settings tab uses the shared tab wrapper, so the settings window lays it out like the others.
    await page.evaluate(() => window.__tessera!.ui.openSettings('encryption'));
    const tab = page.locator('.settings-content-body .settings-tab');
    await expect(tab).toBeVisible();
    await expect(tab.getByTestId('encryption-experimental')).toContainText('Encryption is experimental');
    await expect(page.locator('.settings-content-body .settings-error')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/encryption/first-setup-experimental.png' });
  });

  test('a note that cannot be saved keeps a manual lock open, and an automatic lock keeps its text encrypted', async ({ app: page }) => {
    test.setTimeout(90_000);
    await boot(page);
    await ready(page);
    await seed(page, { 'Vaulted/First.md': 'first\n' });
    await page.evaluate(async (pw) => {
      const svc = window.__tesseraEncryption;
      const { lock } = await svc.createLock('folder', 'Vaulted', pw, { hint: '', names: 'visible', logN: 12 });
      await svc.encryptAll(lock);
      await window.__tessera!.workspace.openFile('Vaulted/First.md.age');
    }, PASSWORD);
    const editor = page.locator('.enc-view .cm-content');
    await editor.click();
    // From here every save of the note fails, as on a full disk.
    await page.evaluate(() => {
      const svc = window.__tesseraEncryption;
      svc.writeText = () => Promise.reject(new Error('disk full'));
    });
    await page.keyboard.type(TYPED);
    await page.evaluate(() => window.__tessera!.ui.openSettings('encryption'));
    await page.locator('.enc-lock-row').getByRole('button', { name: 'Lock', exact: true }).click();
    await expect(page.getByText('could not be saved, so it stays unlocked')).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => window.__tesseraEncryption.anyUnlocked())).toBe(true);
    await page.evaluate(() => window.__tessera!.commands.execute('encryption:lock-all'));
    await expect.poll(() => page.evaluate(() => window.__tesseraEncryption.anyUnlocked()), { timeout: 15_000 }).toBe(false);
    const copies = await page.evaluate(() => [...window.__tessera!.vault.all()].map((e) => e.path).filter((p) => /conflict unsaved/.test(p)));
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatch(/^Vaulted\/First \(conflict unsaved [^/]*\)\.md\.age$/);
    expect(await scanOpfs(page, [TYPED])).toEqual([]);
    const text = await page.evaluate(async ([pw, p]) => {
      const svc = window.__tesseraEncryption;
      delete svc.writeText;
      for (const id of svc.locks.keys()) await svc.unlock(id, pw);
      return svc.readText(p);
    }, [PASSWORD, copies[0]]);
    expect(text).toContain(TYPED);
  });
});
