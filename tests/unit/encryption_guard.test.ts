import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createNoteAt } from '@/features/workflow/shared/vaultUtils';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { createLock, encryptToRecipients, serializeLockFile } from '@/features/encryption/format';
import { copyOrigin } from '@/features/encryption/paths';
import { type DeviceRecords, EncryptionService, MAX_FILE_BYTES, memoryRecords, type ServiceHooks } from '@/features/encryption/service';

const FAST = 10;
const SECRET = 'Zebraplaintext4417';
const dec = new TextDecoder();

async function setup(files: Record<string, string>, hooks: ServiceHooks = {}, records: DeviceRecords = memoryRecords()) {
  const fs = new MemoryFS('t', files);
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore(), hooks, records);
  return { fs, vault, svc, records };
}

/** Every path and byte on disk, dot files included. */
async function disk(fs: MemoryFS): Promise<string> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.list(dir)) {
      out.push(e.path);
      if (e.stat.type === 'folder') await walk(e.path);
      else out.push(dec.decode(await fs.readBinary(e.path)));
    }
  };
  await walk('');
  return out.join('\n');
}

const plainInside = (vault: Vault, root: string) => vault.files().map((f) => f.path).filter((p) => p.startsWith(`${root}/`) && !p.endsWith('.age'));

/** Every way Tessera code puts a new file somewhere goes through one of these vault calls. */
const ENTRY_POINTS: [string, (vault: Vault) => Promise<unknown>][] = [
  ['vault.create (new note, template, periodic note, URI action, plugin API, paste, import)', (v) => v.create('Box/New.md', `${SECRET} create`)],
  ['vault.create of a binary file (attachment, paste)', (v) => v.create('Box/scan.pdf', new TextEncoder().encode(`${SECRET} pdf`))],
  ['vault.modify of a missing file', (v) => v.modify('Box/Made by modify.md', `${SECRET} modify`)],
  ['createNoteAt (periodic notes)', (v) => createNoteAt({ vault: v } as never, 'Box/2026/2026-12-09.md', `${SECRET} daily`)],
  ['vault.rename of a plain note into the lock (move, drag)', (v) => v.rename('Out/Loose.md', 'Box/Loose.md')],
  ['vault.rename of a folder of plain notes into the lock', (v) => v.rename('Out/Sub', 'Box/Sub')],
];

describe('nothing unencrypted lands inside a lock', { timeout: 60_000 }, () => {
  for (const names of ['visible', 'hidden'] as const) {
    it(`unlocked (${names} names): every entry point writes ciphertext`, async () => {
      const { fs, vault, svc } = await setup({ 'Box/a.md': 'a', 'Out/Loose.md': `${SECRET} loose`, 'Out/Sub/one.md': `${SECRET} one` });
      const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names, logN: FAST });
      await svc.encryptAll(lock);
      for (const [name, run] of ENTRY_POINTS) await expect(run(vault), name).resolves.toBeTruthy();
      expect(plainInside(vault, 'Box')).toEqual([]);
      expect(await disk(fs)).not.toContain(SECRET);
      expect(vault.exists('Out/Loose.md')).toBe(false);
      // Each still reads back as written.
      const texts = await Promise.all(vault.files().filter((f) => f.path.endsWith('.age')).map((f) => svc.readBytes(f.path).then((b) => dec.decode(b))));
      for (const want of ['create', 'pdf', 'modify', 'daily', 'loose', 'one']) expect(texts.some((t) => t === `${SECRET} ${want}`), want).toBe(true);
    });
  }

  it('locked: every entry point is refused with a clear error and writes nothing', async () => {
    const { fs, vault, svc } = await setup({ 'Box/a.md': 'a', 'Out/Loose.md': `${SECRET} loose`, 'Out/Sub/one.md': `${SECRET} one` });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    await svc.lock(lock.id);
    for (const [name, run] of ENTRY_POINTS) await expect(run(vault), name).rejects.toThrow(/is locked\. Unlock it first/);
    expect(plainInside(vault, 'Box')).toEqual([]);
    expect((await disk(fs)).split('\n').filter((l) => l.startsWith('Box/') && !/\.age$|\.tessera-/.test(l))).toEqual([]);
    expect(vault.exists('Out/Loose.md')).toBe(true);
  });

  it('an existing encrypted note answers for its plain path, locked or not', async () => {
    const { vault, svc } = await setup({ 'Journal/2026-12-09.md': `${SECRET} day` });
    const { lock } = await svc.createLock('folder', 'Journal', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    expect((await vault.create('Journal/2026-12-09.md', 'template')).path).toBe('Journal/2026-12-09.md.age');
    await svc.lock(lock.id);
    expect((await createNoteAt({ vault } as never, 'Journal/2026-12-09.md', 'template')).path).toBe('Journal/2026-12-09.md.age');
    expect(plainInside(vault, 'Journal')).toEqual([]);
  });

  it('plain text written to an encrypted path is encrypted, or refused while locked', async () => {
    const { fs, vault, svc } = await setup({ 'Box/a.md': 'a' });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    await vault.modify('Box/a.md.age', `${SECRET} via modify`);
    expect(await svc.readText('Box/a.md.age')).toBe(`${SECRET} via modify`);
    await vault.process('Box/a.md.age', () => `${SECRET} via process`).catch(() => {});
    expect(await disk(fs)).not.toContain(SECRET);
    await svc.lock(lock.id);
    await expect(vault.modify('Box/a.md.age', `${SECRET} locked`)).rejects.toThrow(/is locked/);
    expect(await disk(fs)).not.toContain(SECRET);
  });

  it('a folder with hidden names keeps subfolders inside the headers, never on disk', async () => {
    const { fs, vault, svc } = await setup({ 'Box/a.md': 'a' });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'hidden', logN: FAST });
    await svc.encryptAll(lock);
    await vault.createFolder('Box/Divorce lawyer');
    const e = await vault.create('Box/Divorce lawyer/notes.md', 'x');
    expect(svc.logicalPath(e.path)).toBe('Box/Divorce lawyer/notes.md');
    expect(await disk(fs)).not.toContain('Divorce lawyer');
    await expect(vault.rename(e.path, 'Box/Other/notes.md')).resolves.toBeTruthy();
    expect(svc.logicalPath(e.path)).toBe('Box/Other/notes.md');
    expect(await disk(fs)).not.toContain('Other');
  });

  it('renaming a hidden-names file changes only its header; the typed name never reaches disk', async () => {
    const { fs, vault, svc } = await setup({ 'Box/a.md': 'body' });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'hidden', logN: FAST });
    await svc.encryptAll(lock);
    const [file] = vault.files().filter((f) => f.path.endsWith('.age'));
    const e = await vault.rename(file.path, 'Box/Secret plans.md');
    expect(e.path).toBe(file.path);
    expect(svc.logicalPath(file.path)).toBe('Box/Secret plans.md');
    expect(await disk(fs)).not.toContain('Secret plans');
    expect(await svc.readText(file.path)).toBe('body');
  });

  it('dropping .age from a name keeps the file encrypted once, with its header up to date', async () => {
    const { fs, vault, svc } = await setup({ 'Box/a.md': `${SECRET}` });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const e = await vault.rename('Box/a.md.age', 'Box/b.md');
    expect(e.path).toBe('Box/b.md.age');
    expect(plainInside(vault, 'Box')).toEqual([]);
    const { text, notices } = await svc.open('Box/b.md.age');
    expect(text).toBe(SECRET);
    expect(notices).toEqual([]);
    expect(await disk(fs)).not.toContain(SECRET);
  });

  it('an encrypted file does not leave its locked folder by a move', async () => {
    const { vault, svc } = await setup({ 'Box/a.md': 'x' });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    await expect(vault.rename('Box/a.md.age', 'a.md.age')).rejects.toThrow(/stay inside their locked folder/);
  });

  it('a rename inside Tessera while locked raises no "renamed outside Tessera" notice', async () => {
    const { vault, svc } = await setup({ 'Box/a.md': 'x' });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    await svc.lock(lock.id);
    await vault.rename('Box/a.md.age', 'Box/c.md.age');
    await svc.unlock(lock.id, 'pw');
    expect((await svc.open('Box/c.md.age')).notices).toEqual([]);
  });
});

describe('what a plugin reaches', { timeout: 60_000 }, () => {
  // The plugin API's vault (src/features/customize/plugins/api.ts) forwards read to vault.read,
  // write to vault.modify and create to vault.create, so these calls are exactly what a plugin gets.
  it('plugin vault reads return ciphertext, and plugin writes into a lock are encrypted or refused', async () => {
    const { fs, vault, svc } = await setup({ 'Box/a.md': SECRET });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    expect(await vault.read('Box/a.md.age')).not.toContain(SECRET);
    await vault.modify('Box/plugin.md', `${SECRET} from a plugin`);
    await vault.create('Box/plugin2.md', `${SECRET} from a plugin`);
    expect(await disk(fs)).not.toContain(SECRET);
    await svc.lock(lock.id);
    await expect(vault.modify('Box/plugin3.md', SECRET)).rejects.toThrow(/is locked/);
  });
});

describe('lock replacement, credentials and key files', { timeout: 60_000 }, () => {
  it('a replaced lock is read-only until the user confirms it', async () => {
    const records = memoryRecords();
    const { fs, svc } = await setup({ 'Box/a.md': SECRET }, {}, records);
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const evil = await createLock('evil', { hint: 'reset', logN: FAST });
    await fs.writeText('Box/.tessera-key.age', evil.keyFile);
    await fs.writeText('Box/.tessera-lock', serializeLockFile(evil.lockFile));
    const vault2 = new Vault(fs);
    await vault2.load();
    const svc2 = new EncryptionService(fs, vault2, createCryptoCore(), {}, records);
    await svc2.discover();
    const id = svc2.lockOf('Box/a.md.age')!.id;
    expect(svc2.locks.get(id)!.replaced).toBe(true);
    await svc2.unlock(id, 'evil');
    expect(svc2.isUntrusted(id)).toBe(true);
    await expect(svc2.createText('Box/new.md', 'typed')).rejects.toMatchObject({ kind: 'untrusted' });
    await expect(vault2.create('Box/new2.md', 'typed')).rejects.toMatchObject({ kind: 'untrusted' });
    await svc2.trust(id);
    await expect(svc2.createText('Box/new.md', 'typed')).resolves.toMatch(/\.age$/);
    // Confirmed once, the next unlock is quiet.
    await svc2.lock(id);
    expect(await svc2.unlock(id, 'evil')).toEqual([]);
  });

  it('a lock removed and made again at the same place raises no warning', async () => {
    const records = memoryRecords();
    const { svc } = await setup({ 'Box/a.md': 'x' }, {}, records);
    const first = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(first.lock);
    await svc.decryptAll(first.lock);
    const second = await svc.createLock('folder', 'Box', 'pw2', { hint: '', names: 'visible', logN: FAST });
    await svc.lock(second.lock.id);
    expect(await svc.unlock(second.lock.id, 'pw2')).toEqual([]);
  });

  it('writes the header lock id from the key file, not the unauthenticated lock file', async () => {
    const { fs, svc } = await setup({ 'Box/a.md': 'x' });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    const real = lock.lockFile.lock;
    await svc.encryptAll(lock);
    await fs.writeText('Box/.tessera-lock', serializeLockFile({ ...lock.lockFile, lock: 'aaaaaaaaaaaaaaaaaaaaaaaaaa' }));
    const vault2 = new Vault(fs);
    await vault2.load();
    // Saves encrypt on this thread to the public recipients, which is where the header is filled in.
    const svc2 = new EncryptionService(fs, vault2, createCryptoCore(), {}, memoryRecords(), (h, d, to) => encryptToRecipients(to, h, d));
    await svc2.discover();
    await svc2.unlock(svc2.lockOf('Box/a.md.age')!.id, 'pw');
    await new Promise((r) => setTimeout(r, 50));
    await svc2.writeText('Box/a.md.age', 'y');
    svc2.headers.clear();
    await svc2.open('Box/a.md.age');
    expect(svc2.headers.get('Box/a.md.age')!.lock).toBe(real);
  });

  it('the worker refuses key changes without the current password, and the recovery key counts as one', async () => {
    const { svc } = await setup({ 'Box/a.md': 'x' });
    const { lock, recoveryKey } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await expect(svc.crypto.rewrap(lock.id, 'x', FAST)).rejects.toMatchObject({ kind: 'wrong-key' });
    await expect(svc.crypto.authorize(lock.id, 'wrong')).rejects.toMatchObject({ kind: 'wrong-key' });
    await svc.crypto.authorize(lock.id, 'pw');
    await svc.crypto.authorize(lock.id, recoveryKey.toLowerCase().replace(/(.{8})/g, '$1 '));
    // A fresh unlock is no credential: every key change needs the password or the recovery key.
    await expect(svc.crypto.rotate(lock.id, 'pw2', FAST)).rejects.toMatchObject({ kind: 'wrong-key' });
    await svc.crypto.rotate(lock.id, 'pw2', FAST, 'pw');
    await svc.crypto.cancelRotation(lock.id);
    await expect(svc.crypto.rotate(lock.id, 'pw3', FAST)).rejects.toMatchObject({ kind: 'wrong-key' });
  });

  it('a key file that does not read back is replaced by the previous one, and a leftover copy still unlocks', async () => {
    const { fs, svc } = await setup({ 'Box/a.md': SECRET });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const before = await fs.readText('Box/.tessera-key.age');
    const write = fs.writeText.bind(fs);
    fs.writeText = async (p: string, d: string) => write(p, p === 'Box/.tessera-key.age' && d !== before ? d.slice(0, 40) : d);
    await expect(svc.changePassword(lock.id, 'new', 'pw')).rejects.toMatchObject({ kind: 'damaged' });
    fs.writeText = write;
    expect(await fs.readText('Box/.tessera-key.age')).toBe(before);
    // A crash between writing the new key file and removing the copy: the copy still opens.
    await fs.writeText('Box/.tessera-key.age.previous', before);
    await fs.writeText('Box/.tessera-key.age', 'garbage');
    await svc.lock(lock.id);
    const warnings = await svc.unlock(lock.id, 'pw');
    expect(warnings.join(' ')).toMatch(/previous version/);
    expect(await svc.readText('Box/a.md.age')).toBe(SECRET);
  });

  it('copies of a note with its own lock find that lock', () => {
    expect(copyOrigin('Ideas/Plans (conflict 2026-12-09 1015).md.age')).toContain('Ideas/Plans.md.age');
    expect(copyOrigin("Ideas/Plans (Anil's conflicted copy 2026-12-09).md.age")).toContain('Ideas/Plans.md.age');
    expect(copyOrigin('Ideas/Plans 2.md.age')).toContain('Ideas/Plans.md.age');
    expect(copyOrigin('Ideas/Plans (1).md.age')).toContain('Ideas/Plans.md.age');
    expect(copyOrigin('Ideas/Plans.md.sync-conflict-20261209-101500-ABCDEFG.age')).toContain('Ideas/Plans.md.age');
    expect(copyOrigin('Ideas/Plans.md.age')).toEqual([]);
  });
});

describe('conversion edge cases', { timeout: 60_000 }, () => {
  it('edits typed while a note is converted end up encrypted, and nothing plain comes back', async () => {
    let text = `${SECRET} first`;
    let released = false;
    const { fs, vault, svc } = await setup(
      { 'Box/a.md': text },
      {
        hold: () => ({ text: () => text, release: () => (released = true) }),
        fault: (step) => {
          if (step === 'verify') text = `${SECRET} typed during conversion`;
        },
        moved: async () => {
          text = `${SECRET} typed while the tab moved`;
        },
      },
    );
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    const [r] = await svc.encryptAll(lock);
    expect(r.state).toBe('encrypted');
    expect(released).toBe(false);
    expect(await svc.readText('Box/a.md.age')).toBe(`${SECRET} typed while the tab moved`);
    expect(vault.exists('Box/a.md')).toBe(false);
    expect(await disk(fs)).not.toContain(SECRET);
  });

  it('a file above the size cap is left plain with a clear reason', async () => {
    const { fs, vault, svc } = await setup({ 'Box/a.md': 'x' });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    const stat = fs.stat.bind(fs);
    fs.stat = async (p) => {
      const s = await stat(p);
      return s && p === 'Box/a.md' ? { ...s, size: MAX_FILE_BYTES + 1 } : s;
    };
    const [r] = await svc.encryptAll(lock);
    expect(r).toMatchObject({ state: 'failed', error: expect.stringMatching(/256 MB/) });
    expect(vault.exists('Box/a.md')).toBe(true);
    expect(svc.unencrypted(lock)).toEqual(['Box/a.md']);
  });

  it('two windows on one note: each sees the other\'s saves and neither saves stale text over them', async () => {
    const { fs, svc } = await setup({ 'Box/a.md': 'start' });
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const vault2 = new Vault(fs);
    await vault2.load();
    const other = new EncryptionService(fs, vault2, createCryptoCore());
    await other.discover();
    await other.unlock(lock.id, 'pw');
    expect(await svc.readText('Box/a.md.age')).toBe('start');
    expect(await other.readText('Box/a.md.age')).toBe('start');
    await svc.writeText('Box/a.md.age', 'from window one');
    expect(await other.readText('Box/a.md.age')).toBe('from window one');
    await other.writeText('Box/a.md.age', 'from window two');
    expect(await svc.readText('Box/a.md.age')).toBe('from window two');
    const { notices } = await svc.open('Box/a.md.age');
    expect(notices.filter((n) => n.kind === 'rollback')).toEqual([]);
  });
});
