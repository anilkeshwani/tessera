import { writeFromOutside } from '@/core/fs/writeGuard';
import { describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { EncryptionError, encryptToRecipients } from '@/features/encryption/format';
import { type DeviceRecords, EncryptionService, memoryRecords, type ServiceHooks, type Step } from '@/features/encryption/service';

const FAST = 10;
const SECRET = 'launch code 7741';
const dec = new TextDecoder();

async function setup(files: Record<string, string>, hooks: ServiceHooks = {}, records: DeviceRecords = memoryRecords()) {
  const fs = new MemoryFS('t', files);
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore(), hooks, records);
  return { fs, vault, svc, records };
}

/** A fresh app on the same disk, as after a crash and restart. */
async function restart(fs: MemoryFS, password = 'pw', knownFolders: string[] = [], records: DeviceRecords = memoryRecords()) {
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore(), {}, records);
  await svc.discover(knownFolders);
  for (const id of svc.locks.keys()) await svc.unlock(id, password);
  return { vault, svc };
}

/** Every byte on disk, dot files included, as text. */
async function diskText(fs: MemoryFS): Promise<string> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.list(dir)) {
      if (e.stat.type === 'folder') await walk(e.path);
      else out.push(e.path + '\n' + dec.decode(await fs.readBinary(e.path)));
    }
  };
  await walk('');
  return out.join('\n');
}

const notes = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`Vault/Diary/Day ${i}.md`, `# Day ${i}\n\n${SECRET} #${i}\n`]));

// Password changes wrap at the default work factor (about 0.4 s each), which is slow when suites run in parallel.
describe('encryption service', { timeout: 30_000 }, () => {
  it('locks a folder: ciphertext replaces every note and no plaintext stays on disk', async () => {
    const { fs, vault, svc } = await setup({ ...notes(5), 'Vault/Other.md': 'public' });
    const { lock, recoveryKey } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: 'h', names: 'visible', logN: FAST });
    expect(recoveryKey).toMatch(/^AGE-SECRET-KEY-PQ-1/);
    const results = await svc.encryptAll(lock);
    expect(results.every((r) => r.state === 'encrypted')).toBe(true);
    expect(vault.files().map((f) => f.path).sort()).toEqual([...Array.from({ length: 5 }, (_, i) => `Vault/Diary/Day ${i}.md.age`), 'Vault/Other.md'].sort());
    expect(await diskText(fs)).not.toContain(SECRET);
    expect(await svc.readText('Vault/Diary/Day 3.md.age')).toBe(`# Day 3\n\n${SECRET} #3\n`);
  });

  it('saves on this thread with the public recipients, and the worker key still opens the result', async () => {
    const fs = new MemoryFS('t', notes(1));
    const vault = new Vault(fs);
    await vault.load();
    let local = 0;
    const svc = new EncryptionService(fs, vault, createCryptoCore(), {}, memoryRecords(), (header, data, to) => (local++, encryptToRecipients(to, header, data)));
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const path = 'Vault/Diary/Day 0.md.age';
    await svc.readText(path);
    await vi.waitFor(() => expect(svc['recipients'].size).toBe(1));
    let worker = 0;
    const encrypt = svc.crypto.encrypt.bind(svc.crypto);
    svc.crypto.encrypt = (...a) => (worker++, encrypt(...a));
    await svc.writeText(path, 'saved locally');
    expect([local, worker]).toEqual([1, 0]);
    svc['known'].clear();
    expect(await svc.readText(path)).toBe('saved locally');
    expect(svc.headers.get(path)!.seq).toBe(2);
    await svc.lock(lock.id);
    expect(svc['recipients'].size).toBe(0);
  });

  it('answers the pre-save read from memory while the bytes are unchanged, and decrypts after an outside change', async () => {
    const { fs, svc } = await setup(notes(1));
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const path = 'Vault/Diary/Day 0.md.age';
    await svc.readText(path);
    await svc.writeText(path, 'mine');
    let decrypts = 0;
    const decrypt = svc.crypto.decrypt.bind(svc.crypto);
    svc.crypto.decrypt = (...a) => (decrypts++, decrypt(...a));
    expect(await svc.readText(path)).toBe('mine');
    expect(decrypts).toBe(0);
    // Another device saved: new bytes on disk are decrypted again.
    const other = await svc.crypto.encrypt(lock.id, { id: svc.headers.get(path)!.id, seq: 9, path: 'Day 0.md' }, new TextEncoder().encode('theirs'));
    await fs.writeBinary(path, other);
    expect(await svc.readText(path)).toBe('theirs');
    expect(decrypts).toBe(1);
    await svc.lock(lock.id);
    await expect(svc.readText(path)).rejects.toBeDefined();
  });

  it('rolls back a conversion when the note is edited meanwhile, so a retry starts clean', async () => {
    const { fs, vault, svc } = await setup(notes(1));
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    // The second stat of the plain file (just before its removal) sees an edit.
    const plain = 'Vault/Diary/Day 0.md';
    const origStat = fs.stat.bind(fs);
    let calls = 0;
    fs.stat = async (p: string) => {
      const s = await origStat(p);
      if (p === plain && s && ++calls === 2) return { ...s, mtime: s.mtime + 1000 };
      return s;
    };
    await expect(svc.encryptFile(lock, plain)).rejects.toThrow(/changed while it was being encrypted/);
    expect(vault.exists(plain)).toBe(true);
    expect(vault.exists(`${plain}.age`)).toBe(false);
    fs.stat = origStat;
    expect((await svc.encryptFile(lock, plain)).state).toBe('encrypted');
    expect(vault.exists(plain)).toBe(false);
  });

  it('distinguishes a wrong password from a damaged key file', async () => {
    const { fs, svc } = await setup(notes(1));
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.lock(lock.id);
    await expect(svc.unlock(lock.id, 'nope')).rejects.toMatchObject({ kind: 'wrong-key' });
    const armored = await fs.readText(lock.files.key);
    const at = armored.indexOf('\n', armored.indexOf('\n') + 1) + 10;
    await fs.writeText(lock.files.key, armored.slice(0, at) + (armored[at] === 'A' ? 'B' : 'A') + armored.slice(at + 1));
    await expect(svc.unlock(lock.id, 'pw')).rejects.toMatchObject({ kind: 'damaged' });
  });

  it('opens a tampered note with an error and no partial text', async () => {
    const { fs, svc } = await setup({ 'N/a.md': SECRET.repeat(5000) });
    const { lock } = await svc.createLock('folder', 'N', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const bytes = (await fs.readBinary('N/a.md.age')).slice();
    bytes[bytes.length - 100] ^= 1;
    await fs.writeBinary('N/a.md.age', bytes);
    const err = await svc.readText('N/a.md.age').catch((e) => e);
    expect(err).toBeInstanceOf(EncryptionError);
    expect(err.kind).toBe('damaged');
  });

  const steps: Step[] = ['read', 'write', 'readback', 'verify', 'rename', 'remove'];
  for (const step of steps) {
    it(`never loses a note when encryption crashes after "${step}", and resumes`, async () => {
      let armed = true;
      const hooks: ServiceHooks = {
        fault(s, path) {
          if (armed && s === step && path.endsWith('Day 2.md')) {
            armed = false;
            throw new Error('simulated crash');
          }
        },
      };
      const { fs, svc } = await setup(notes(4), hooks);
      const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
      const first = await svc.encryptAll(lock, { concurrency: 1 });
      expect(first.find((r) => r.path.endsWith('Day 2.md'))?.state).toBe('failed');

      // Every note is readable from disk in one form or the other.
      const after = await restart(fs);
      for (let i = 0; i < 4; i++) {
        const p = `Vault/Diary/Day ${i}.md`;
        const plain = await fs.stat(p);
        const text = plain ? dec.decode(await fs.readBinary(p)) : await after.svc.readText(p + '.age');
        expect(text).toBe(`# Day ${i}\n\n${SECRET} #${i}\n`);
      }
      const lock2 = after.svc.folderLock('Vault/Diary')!;
      const again = await after.svc.encryptAll(lock2);
      expect(again.every((r) => r.state === 'encrypted')).toBe(true);
      expect(await diskText(fs)).not.toContain(SECRET);
      expect((await fs.list('Vault/Diary')).some((e) => e.path.endsWith('.partial'))).toBe(false);
    });

    it(`never loses a note when removing encryption crashes after "${step}", and resumes`, async () => {
      let armed = false;
      const hooks: ServiceHooks = {
        fault(s, path) {
          if (armed && s === step && path.endsWith('Day 1.md.age')) {
            armed = false;
            throw new Error('simulated crash');
          }
        },
      };
      const { fs, svc } = await setup(notes(3), hooks);
      const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
      await svc.encryptAll(lock);
      armed = true;
      await svc.decryptAll(lock, { concurrency: 1 });
      const after = await restart(fs, 'pw', ['Vault/Diary']);
      const lock2 = after.svc.folderLock('Vault/Diary');
      expect(lock2).toBeDefined();
      await after.svc.decryptAll(lock2!);
      for (let i = 0; i < 3; i++) expect(dec.decode(await fs.readBinary(`Vault/Diary/Day ${i}.md`))).toBe(`# Day ${i}\n\n${SECRET} #${i}\n`);
      expect(after.vault.files().some((f) => f.path.endsWith('.age'))).toBe(false);
      expect(await fs.stat('Vault/Diary/.tessera-lock')).toBeNull();
    });
  }

  it('refuses to remove a plaintext note that differs from an existing ciphertext', async () => {
    const { fs, svc } = await setup({ 'N/a.md': 'one' });
    const { lock } = await svc.createLock('folder', 'N', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    await writeFromOutside(fs, 'N/a.md', () => fs.writeText('N/a.md', 'two'));
    const { svc: s2 } = await restart(fs);
    const [r] = await s2.encryptAll(s2.folderLock('N')!);
    expect(r.state).toBe('failed');
    expect(dec.decode(await fs.readBinary('N/a.md'))).toBe('two');
    expect(await s2.readText('N/a.md.age')).toBe('one');
  });

  it('changes the password by rewrapping, and the recovery key still opens the lock', async () => {
    const { fs, svc } = await setup(notes(2));
    const { lock, recoveryKey } = await svc.createLock('folder', 'Vault/Diary', 'old', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const before = await fs.readBinary('Vault/Diary/Day 0.md.age');
    // The worker checks the current password: a caller without it gets nothing.
    await expect(svc.changePassword(lock.id, 'new')).rejects.toMatchObject({ kind: 'wrong-key' });
    await expect(svc.changePassword(lock.id, 'new', 'not it')).rejects.toMatchObject({ kind: 'wrong-key' });
    await svc.changePassword(lock.id, 'new', 'old');
    expect(await fs.stat('Vault/Diary/.tessera-key.age.previous')).toBeNull();
    expect(await fs.readBinary('Vault/Diary/Day 0.md.age')).toBe(before);
    const { svc: s2 } = await restart(fs, 'new');
    expect(await s2.readText('Vault/Diary/Day 0.md.age')).toContain(SECRET);
    const s3 = (await restart(fs, 'new')).svc;
    await s3.lockAll();
    await expect(s3.unlock(lock.id, 'old')).rejects.toMatchObject({ kind: 'wrong-key' });
    await s3.unlockWithRecovery(lock.id, recoveryKey);
    expect(await s3.readText('Vault/Diary/Day 1.md.age')).toContain(SECRET);
  });

  it('locks a single note with its own lock files beside it', async () => {
    const { fs, svc } = await setup({ 'Ideas/Plans.md': SECRET, 'Ideas/Open.md': 'x' });
    const { lock } = await svc.createLock('note', 'Ideas/Plans.md.age', 'pw', { hint: '', names: 'visible', logN: FAST });
    const r = await svc.encryptFile(lock, 'Ideas/Plans.md');
    expect(r.state).toBe('encrypted');
    expect(await fs.stat('Ideas/.Plans.md.age.tessera-lock')).not.toBeNull();
    const { svc: s2 } = await restart(fs);
    expect(s2.lockOf('Ideas/Plans.md.age')?.kind).toBe('note');
    expect(s2.lockOf('Ideas/Open.md')).toBeUndefined();
    await s2.renameRoot('Ideas/Plans.md.age', 'Ideas/Plan B.md.age');
    expect(await fs.stat('Ideas/.Plan B.md.age.tessera-key.age')).not.toBeNull();
  });

  it('re-encrypts every file to new keys, resumably, and old keys stop opening new saves', async () => {
    const { fs, svc } = await setup(notes(3));
    const { lock, recoveryKey: oldRecovery } = await svc.createLock('folder', 'Vault/Diary', 'old', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    // A device that never saw the new key file saves with the old key.
    const offline = await restart(fs, 'old');
    await offline.svc.readText('Vault/Diary/Day 1.md.age');
    const changed = await svc.changePasswordAndReencrypt(lock.id, 'new', { current: 'old' });
    const recoveryKey = changed.recoveryKey;
    const results = await changed.results;
    expect(results.filter((r) => r.state === 'encrypted').length).toBe(3);
    expect(recoveryKey).not.toBe(oldRecovery);
    await offline.svc.writeText('Vault/Diary/Day 1.md.age', 'written offline');
    expect(await svc.readText('Vault/Diary/Day 1.md.age')).toBe('written offline');
    const again = await svc.reencryptRetired(lock);
    expect(again.filter((r) => r.state === 'encrypted').map((r) => r.path)).toEqual(['Vault/Diary/Day 1.md.age']);
    const fresh = await restart(fs, 'new');
    await fresh.svc.lockAll();
    await expect(fresh.svc.unlock(lock.id, 'old')).rejects.toMatchObject({ kind: 'wrong-key' });
    await expect(fresh.svc.unlockWithRecovery(lock.id, oldRecovery)).rejects.toBeInstanceOf(EncryptionError);
    await fresh.svc.unlockWithRecovery(lock.id, recoveryKey);
    expect(await fresh.svc.readText('Vault/Diary/Day 0.md.age')).toContain(SECRET);
  });

  it('flags a note moved or swapped outside Tessera, and a rollback', async () => {
    const { fs, svc, records } = await setup({ 'N/a.md': 'A', 'N/b.md': 'B' });
    const { lock } = await svc.createLock('folder', 'N', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const old = await fs.readBinary('N/a.md.age');
    await svc.writeText('N/a.md.age', 'A2');
    // Swap the two files on disk.
    const a = await fs.readBinary('N/a.md.age');
    await fs.writeBinary('N/a.md.age', await fs.readBinary('N/b.md.age'));
    await fs.writeBinary('N/b.md.age', a);
    const { notices } = await svc.open('N/a.md.age');
    expect(notices.map((n) => n.kind)).toContain('moved');
    // Roll a.md back to the version before the last save.
    await fs.writeBinary('N/b.md.age', old);
    const { svc: s2 } = await restart(fs, 'pw', [], records);
    expect((await s2.open('N/b.md.age')).notices.map((n) => n.kind)).toEqual(expect.arrayContaining(['moved', 'rollback']));
  });

  it('keeps a pinned folder locked when its lock files disappear, and lists plaintext that appears inside', async () => {
    const records = memoryRecords();
    const { fs, svc } = await setup(notes(2), {}, records);
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    await fs.remove('Vault/Diary/.tessera-lock');
    await fs.remove('Vault/Diary/.tessera-key.age');
    await writeFromOutside(fs, 'Vault/Diary/Dropped in.md', () => fs.writeText('Vault/Diary/Dropped in.md', 'plain'));
    const vault = new Vault(fs);
    await vault.load();
    const s2 = new EncryptionService(fs, vault, createCryptoCore(), {}, records);
    await s2.discover();
    const l2 = s2.lockOf('Vault/Diary/New.md');
    expect(l2?.missing).toBe(true);
    await expect(s2.unlock(l2!.id, 'pw')).rejects.toMatchObject({ kind: 'damaged' });
    expect(s2.unencrypted(l2!)).toEqual(['Vault/Diary/Dropped in.md']);
  });

  it('warns when the key file was replaced by one this device never saw', async () => {
    const records = memoryRecords();
    const { fs, svc } = await setup(notes(1), {}, records);
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    const other = await setup({ 'X/a.md': 'x' });
    const { lock: l2 } = await other.svc.createLock('folder', 'X', 'pw', { hint: '', names: 'visible', logN: FAST });
    // Same lock uid in the plain lock file, foreign keys in the key file.
    await fs.writeText(lock.files.key, await other.fs.readText(l2.files.key));
    await svc.lockAll();
    const warnings = await svc.unlock(lock.id, 'pw');
    expect(warnings.join(' ')).toMatch(/does not match|changed/);
  });

  describe('hidden names', () => {
    it('stores files under random names and keeps every name out of the disk', async () => {
      const { fs, vault, svc } = await setup({ 'Box/Projects/Secret plan.md': SECRET, 'Box/Taxes 2026.pdf': 'PDF' });
      const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'hidden', logN: FAST });
      await svc.encryptAll(lock);
      const disk = await diskText(fs);
      expect(disk).not.toContain('Secret plan');
      expect(disk).not.toContain('Taxes');
      expect(disk).not.toContain('Projects');
      expect(vault.files().every((f) => /^Box\/[a-z2-7]{26}\.age$/.test(f.path))).toBe(true);
      const { svc: s2 } = await restart(fs);
      expect(s2.vault.files().map((f) => s2.logicalPath(f.path)).sort()).toEqual(['Box/Projects/Secret plan.md', 'Box/Taxes 2026.pdf']);
      await s2.decryptAll(s2.folderLock('Box')!);
      expect(dec.decode(await fs.readBinary('Box/Projects/Secret plan.md'))).toBe(SECRET);
    });

    it('never writes outside the folder or over another file for a planted ciphertext', async () => {
      const { fs, svc } = await setup({ 'Box/a.md': 'A', 'Outside.md': 'keep me' });
      const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'hidden', logN: FAST });
      await svc.encryptAll(lock);
      // Someone who knows the lock's public keys plants files with hostile headers.
      // The header encoder refuses nothing, so a planted file can carry any path.
      const { encryptFile } = await import('@/features/encryption/format');
      const { parseKeyFilePlaintext } = await import('@/features/encryption/format');
      const { armor, Decrypter } = await import('age-encryption');
      const kd = new Decrypter();
      kd.addPassphrase('pw');
      const key = await parseKeyFilePlaintext(await kd.decrypt(armor.decode(await fs.readText(lock.files.key)), 'text'));
      for (const [name, path] of [['plant1', '../Outside.md'], ['plant2', 'a.md'], ['plant3', '/abs.md'], ['plant4', 'C:x.md']] as const) {
        const ct = await encryptFile(key, { v: 1, lock: key.uid, id: 'p'.repeat(26), seq: 1, path }, new TextEncoder().encode('EVIL'));
        await fs.writeBinary(`Box/${name}${'x'.repeat(26 - name.length)}.age`, ct);
      }
      const { svc: s2 } = await restart(fs);
      const results = await s2.decryptAll(s2.folderLock('Box')!);
      // Three hostile paths fail as damaged; one of the two files claiming "a.md" is written, the other never overwrites it.
      expect(results.filter((r) => r.state === 'failed').length).toBe(4);
      expect(dec.decode(await fs.readBinary('Outside.md'))).toBe('keep me');
      expect(await fs.stat('abs.md')).toBeNull();
      expect(await fs.stat('Box/C:x.md')).toBeNull();
      expect(s2.vault.files().filter((f) => f.path.endsWith('.age')).length).toBe(4);
      expect(await fs.stat('Box/.tessera-lock')).not.toBeNull();
    });
  });
});
