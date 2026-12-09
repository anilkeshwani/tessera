import { writeFromOutside } from '@/core/fs/writeGuard';
import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { EncryptionService, memoryRecords } from '@/features/encryption/service';

// The write guard must recognize a lock however a caller spells the path: another case (macOS and
// Windows disks ignore case), another Unicode form, dot segments, doubled slashes or a trailing
// dot (Windows drops it). Each spelling below names a place inside the lock "Box" or "Café".

const FAST = 10;
const SECRET = 'Zebraplaintext4417';
const dec = new TextDecoder();
const NFD_CAFE = 'Café';

async function setup(files: Record<string, string>, fs = new MemoryFS('t', files)) {
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore(), {}, memoryRecords());
  return { fs, vault, svc };
}

/** Files (`paths`) and folders on disk, and the text of every file. */
async function disk(fs: MemoryFS): Promise<{ paths: string[]; folders: string[]; text: string }> {
  const paths: string[] = [];
  const folders: string[] = [];
  const texts: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.list(dir)) {
      if (e.stat.type === 'folder') {
        folders.push(e.path);
        await walk(e.path);
      } else {
        paths.push(e.path);
        texts.push(dec.decode(await fs.readBinary(e.path)));
      }
    }
  };
  await walk('');
  return { paths, folders, text: texts.join('\n') };
}

/** Plain files on disk at any spelling of the lock folders. */
const fold = (p: string) => p.normalize('NFC').toLowerCase().split('/').map((s) => s.replace(/[. ]+$/, '') || s).join('/');
const plainInLocks = (paths: string[]) => paths.filter((p) => /^(box|café)\//.test(fold(p)) && !/\.age$/.test(p) && !/\/\.tessera-/.test(p) && !/\/[^/]*\.partial$/.test(p) && !['box', 'café'].includes(fold(p)));

const VARIANTS: [string, (v: Vault) => Promise<unknown>][] = [
  ['create in another case', (v) => v.create('box/c1.md', `${SECRET} c1`)],
  ['modify in upper case', (v) => v.modify('BOX/c2.md', `${SECRET} c2`)],
  ['modify through a dot-dot segment', (v) => v.modify('Out/../Box/c3.md', `${SECRET} c3`)],
  ['modify with a doubled slash', (v) => v.modify('Box//c4.md', `${SECRET} c4`)],
  ['modify with a leading dot segment', (v) => v.modify('./Box/c5.md', `${SECRET} c5`)],
  ['create with a trailing dot on the folder', (v) => v.create('Box./c6.md', `${SECRET} c6`)],
  ['create in decomposed Unicode', (v) => v.create(`${NFD_CAFE}/c7.md`, `${SECRET} c7`)],
  ['modify in decomposed Unicode and another case', (v) => v.modify(`${NFD_CAFE.toUpperCase()}/c8.md`, `${SECRET} c8`)],
  ['create a folder in another case', (v) => v.createFolder('box/sub').then((e) => v.create(`${e.path}/c9.md`, `${SECRET} c9`))],
  ['rename into the lock with a target in another case', (v) => v.rename('Out/Loose.md', 'box/Loose.md')],
];

async function twoLocks() {
  const env = await setup({ 'Box/a.md': 'a', 'Café/b.md': 'b', 'Out/Loose.md': `${SECRET} loose` });
  const { svc } = env;
  const box = (await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST })).lock;
  const cafe = (await svc.createLock('folder', 'Café', 'pw', { hint: '', names: 'visible', logN: FAST })).lock;
  await svc.encryptAll(box);
  await svc.encryptAll(cafe);
  return { ...env, box, cafe };
}

describe('every spelling of a path inside a lock reaches the guard', { timeout: 60_000 }, () => {
  it('unlocked: each spelling writes ciphertext at the lock folder’s own spelling', async () => {
    const { fs, vault, svc } = await twoLocks();
    for (const [name, run] of VARIANTS) await expect(run(vault), name).resolves.toBeTruthy();
    const after = await disk(fs);
    expect(plainInLocks(after.paths)).toEqual([]);
    expect(after.text).not.toContain(SECRET);
    // Nothing landed in a second folder that only differs in spelling.
    expect([...after.paths, ...after.folders].filter((p) => /^(box|BOX|Box\.|Café|CAFÉ)(\/|$)/.test(p))).toEqual([]);
    const texts = await Promise.all(vault.files().filter((f) => f.path.endsWith('.age')).map((f) => svc.readBytes(f.path).then((b) => dec.decode(b))));
    for (const n of ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'loose']) expect(texts, n).toContain(`${SECRET} ${n}`);
  });

  it('locked: each spelling is refused and nothing is written', async () => {
    const { fs, vault, svc } = await twoLocks();
    await svc.lockAll();
    for (const [name, run] of VARIANTS) await expect(run(vault), name).rejects.toThrow(/is locked\. Unlock it first/);
    const after = await disk(fs);
    expect(plainInLocks(after.paths)).toEqual([]);
    expect(after.text.split('\n').filter((t) => t.includes(SECRET))).toEqual([`${SECRET} loose`]);
  });

  it('a case-only rename inside a lock keeps the file encrypted, and the lock follows a case-only rename of its folder', async () => {
    const { fs, vault, svc, box } = await twoLocks();
    const renamed = await vault.rename('Box/a.md.age', 'Box/A.md.age');
    expect(renamed.path).toBe('Box/A.md.age');
    expect(dec.decode(await svc.readBytes('Box/A.md.age'))).toBe('a');
    await vault.rename('Box', 'box');
    const moved = svc.folderLock('box');
    expect(moved?.root).toBe('box');
    expect(svc.isUnlocked(moved!.id)).toBe(true);
    await vault.create('box/after.md', `${SECRET} after`);
    await vault.create('Box/again.md', `${SECRET} again`);
    const after = await disk(fs);
    expect(after.text).not.toContain(`${SECRET} after`);
    expect(after.text).not.toContain(`${SECRET} again`);
    expect(plainInLocks(after.paths)).toEqual([]);
    expect(after.paths).toEqual(expect.arrayContaining(['box/after.md.age', 'box/again.md.age']));
    expect(svc.folderLock('Box')).toBeUndefined();
    expect(box.root).toBe('Box');
  });

  it('a plain file restored from the trash into a lock is encrypted, or refused while locked', async () => {
    const { fs, vault, svc, box } = await twoLocks();
    await vault.create('Out/t1.md', `${SECRET} t1`);
    await vault.create('Out/t2.md', `${SECRET} t2`);
    const r1 = await vault.delete('Out/t1.md', 'vault');
    const r2 = await vault.delete('Out/t2.md', 'vault');
    await vault.restoreTrash(r1!, 'box/t1.md');
    expect(plainInLocks((await disk(fs)).paths)).toEqual([]);
    expect(vault.files().some((f) => /^Box\/t1\.md\.age$/.test(f.path))).toBe(true);
    await svc.lock(box.id);
    await expect(vault.restoreTrash(r2!, 'Box/t2.md')).rejects.toThrow(/is locked\. Unlock it first/);
    expect(plainInLocks((await disk(fs)).paths)).toEqual([]);
  });

  it('a plain file already inside stays flagged when edited, and cannot be edited while the folder is locked', async () => {
    const { fs, vault, svc, box } = await twoLocks();
    await writeFromOutside(fs, 'Box/flag.md', () => fs.writeText('Box/flag.md', 'from a sync tool'));
    vault.applyExternalChanges([{ type: 'create', path: 'Box/flag.md', stat: (await fs.stat('Box/flag.md'))! }]);
    await vault.modify('Box/flag.md', 'edited in Tessera');
    expect(svc.unencrypted(box)).toContain('Box/flag.md');
    await svc.lock(box.id);
    await expect(vault.modify('Box/flag.md', `${SECRET} while locked`)).rejects.toThrow(/is locked/);
    expect(await fs.readText('Box/flag.md')).toBe('edited in Tessera');
  });

  it('a write while the service renames a file of its own is still guarded', async () => {
    const { fs, vault } = await twoLocks();
    await Promise.all([vault.rename('Box/a.md.age', 'Box/renamed.md.age'), vault.create('Box/during.md', `${SECRET} during`)]);
    const after = await disk(fs);
    expect(after.text).not.toContain(`${SECRET} during`);
    expect(plainInLocks(after.paths)).toEqual([]);
  });

  it('before the locks are found, a write next to a lock file waits for them instead of passing', async () => {
    const first = await twoLocks();
    // A new session on the same disk: the service exists but has not looked for locks yet.
    const { fs, vault } = await setup({}, first.fs);
    await expect(vault.create('Box/2026-12-09.md', `${SECRET} early`)).rejects.toThrow(/is locked/);
    await vault.create('Elsewhere/free.md', 'no lock here');
    const after = await disk(fs);
    expect(after.text).not.toContain(`${SECRET} early`);
    expect(plainInLocks(after.paths)).toEqual([]);
  });

  it('before the encryption feature loads, a write next to a lock file loads it first', async () => {
    const first = await twoLocks();
    const fs = first.fs;
    const vault = new Vault(fs);
    await vault.load();
    const { installStartupGuard } = await import('@/features/encryption/startupGuard');
    let loads = 0;
    installStartupGuard(vault, async () => {
      loads++;
      new EncryptionService(fs, vault, createCryptoCore(), {}, memoryRecords());
    });
    await vault.create('Elsewhere/free.md', 'no lock here');
    expect(loads).toBe(0);
    await expect(vault.create('box/early.md', `${SECRET} early`)).rejects.toThrow(/is locked/);
    expect(loads).toBe(1);
    expect((await disk(fs)).text).not.toContain(`${SECRET} early`);
  });

  it('the startup guard looks for the same lock file names the feature writes', async () => {
    const { LOCK_NAMES } = await import('@/features/encryption/startupGuard');
    const { LOCK_FILE, KEY_FILE } = await import('@/features/encryption/lockFormat');
    expect(LOCK_NAMES).toEqual([LOCK_FILE, KEY_FILE]);
  });
});
