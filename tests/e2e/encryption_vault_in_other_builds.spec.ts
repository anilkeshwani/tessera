import type { Page } from '@playwright/test';
import { createLock, encryptFile, serializeLockFile, utf8 } from '../../src/features/encryption/format';
import { folderLockFiles } from '../../src/features/encryption/paths';
import { boot, expect, test } from './panes_harness';

// Opens a vault that holds encrypted notes and lock files in whatever build TESSERA_DIST points at.
// Run it against an older release (built from its tag) to check that a Tessera without the
// encryption feature leaves the files alone: it must not rewrite, rename, index or delete them.

const SECRET = 'Zebraplaintext4417';

async function fixture(): Promise<Record<string, number[]>> {
  const lock = await createLock('pw', { hint: 'hint', names: 'visible', logN: 10 });
  const files = folderLockFiles('Locked');
  const out: Record<string, number[]> = {
    [files.key]: [...utf8(lock.keyFile)],
    [files.lock]: [...utf8(serializeLockFile(lock.lockFile))],
    'Open.md': [...utf8('# Open\n\n[[Plans]] ![[Plans]]\n')],
  };
  for (const name of ['Plans', 'Diary']) {
    const ct = await encryptFile(lock.key, { v: 1, lock: lock.key.uid, id: `${name.toLowerCase()}`.padEnd(26, 'a'), seq: 1, path: `${name}.md` }, utf8(`# ${name}\n\n${SECRET}\n`));
    out[`Locked/${name}.md.age`] = [...ct];
  }
  return out;
}

async function snapshot(page: Page, paths: string[]): Promise<Record<string, number[] | null>> {
  return page.evaluate(async (ps) => {
    const fs = window.__tessera!.vault.fs;
    const out: Record<string, number[] | null> = {};
    for (const p of ps) out[p] = await fs.readBinary(p).then((b) => [...b], () => null);
    return out;
  }, paths);
}

test('a vault with encrypted notes opens without changing them', async ({ app: page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop only');
  test.setTimeout(90_000);
  await boot(page);
  const files = await fixture();
  await page.evaluate(async (f) => {
    const { vault } = window.__tessera!;
    for (const [p, bytes] of Object.entries(f)) {
      const dir = p.split('/').slice(0, -1).join('/');
      if (dir) await vault.fs.mkdir(dir);
      await vault.fs.writeBinary(p, new Uint8Array(bytes));
    }
  }, files);
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera?.vault.exists('Open.md'));
  await page.evaluate(async () => {
    const a = window.__tessera!;
    await a.metadata.ready;
    await a.workspace.openFile('Open.md');
    await a.workspace.openFile('Locked/Plans.md.age', { target: 'tab' });
  });
  await page.waitForTimeout(3_000);
  const after = await snapshot(page, Object.keys(files));
  expect(after).toEqual(files);
  const leftovers = await page.evaluate(() => [...window.__tessera!.vault.all()].map((e) => e.path).filter((p) => p.startsWith('Locked/') && !p.endsWith('.age')));
  expect(leftovers).toEqual([]);
  // Nothing the app stored about the vault holds the note text.
  const stores = await page.evaluate(async (secret) => {
    const hits: string[] = [];
    for (const db of await indexedDB.databases()) {
      if (!db.name) continue;
      const conn = await new Promise<IDBDatabase>((res, rej) => {
        const r = indexedDB.open(db.name!);
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      for (const store of [...conn.objectStoreNames]) {
        const all = await new Promise<unknown[]>((res) => {
          const r = conn.transaction(store).objectStore(store).getAll();
          r.onsuccess = () => res(r.result);
          r.onerror = () => res([]);
        });
        if (JSON.stringify(all).toLowerCase().includes(secret.toLowerCase())) hits.push(`${db.name}/${store}`);
      }
      conn.close();
    }
    return hits;
  }, SECRET);
  expect(stores).toEqual([]);
});
