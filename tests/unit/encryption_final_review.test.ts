import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { setEncryptedAttachmentFolder } from '@/core/encryptedCreate';
import type { Settings } from '@/core/settings';
import { saveAttachment } from '@/features/attachments/save';
import { isCiphertext } from '@/features/encryption/ciphertext';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { EncryptionError } from '@/features/encryption/format';
import { EncryptionService, memoryRecords, type DeviceRecords } from '@/features/encryption/service';
import { installStartupGuard } from '@/features/encryption/startupGuard';

const FAST = 10;
const SECRET = 'Heronplaintext9931';
const enc = new TextEncoder();
const REFUSED = /Tessera does not write unencrypted files into a locked folder/;

async function open(fs: MemoryFS, records: DeviceRecords) {
  const vault = new Vault(fs);
  await vault.load();
  return { vault, svc: new EncryptionService(fs, vault, createCryptoCore(), {}, records) };
}

async function setup() {
  const fs = new MemoryFS('t', { 'Box/a.md': 'a', 'Out/p.md': `${SECRET} p` });
  const records = memoryRecords();
  const { vault, svc } = await open(fs, records);
  await svc.discover();
  const { lock, recoveryKey } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
  await svc.encryptAll(lock);
  return { fs, vault, svc, lock, records, recoveryKey };
}

async function secretIn(fs: MemoryFS, root: string): Promise<string[]> {
  const hits: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.list(dir)) {
      if (e.stat.type === 'folder') await walk(e.path);
      else if (new TextDecoder().decode(await fs.readBinary(e.path)).includes(SECRET)) hits.push(e.path);
    }
  };
  await walk(root);
  return hits;
}

describe('final review of the encryption guard', { timeout: 60_000 }, () => {
  it('a key change always needs the current password or the recovery key', async () => {
    const core = createCryptoCore();
    await core.create('x', 'pw', { hint: '', names: 'visible', logN: FAST });
    await expect(core.rotate('x', 'pw2', FAST)).rejects.toThrow(/current password/);
    await expect(core.rotate('x', 'pw2', FAST, 'nope')).rejects.toThrow(/wrong/);
    await expect(core.rotate('x', 'pw2', FAST, 'pw')).resolves.toBeTruthy();
    const { svc, lock, recoveryKey } = await setup();
    await expect(svc.changePasswordAndReencrypt(lock.id, 'pw2')).rejects.toThrow(/current password/);
    await expect(svc.changePasswordAndReencrypt(lock.id, 'pw2', { current: recoveryKey })).resolves.toBeTruthy();
  });

  for (const kind of ['remote', 'capacitor']) {
    it(`a ${kind} vault lists locks as locked and refuses to unlock or create one`, async () => {
      const { fs, svc, lock, records, recoveryKey } = await setup();
      await svc.lock(lock.id);
      svc.dispose();
      Object.defineProperty(fs, 'kind', { value: kind });
      const { vault, svc: there } = await open(fs, records);
      await there.discover();
      expect([...there.locks.keys()]).toEqual([lock.id]);
      expect(there.unsupported()).toMatch(/does not unlock or create/);
      const unsupported = (p: Promise<unknown>) => p.then(() => 'resolved', (e) => (e instanceof EncryptionError ? e.kind : String(e)));
      expect(await unsupported(there.unlock(lock.id, 'pw'))).toBe('unsupported');
      expect(await unsupported(there.unlockWithRecovery(lock.id, recoveryKey))).toBe('unsupported');
      expect(await unsupported(there.createLock('folder', 'Out', 'pw', { hint: '', names: 'visible', logN: FAST }))).toBe('unsupported');
      expect(await unsupported(there.createLock('note', 'Out/p.md.age', 'pw', { hint: '', names: 'visible', logN: FAST }))).toBe('unsupported');
      expect(there.isUnlocked(lock.id)).toBe(false);
      expect((await fs.list('Out')).map((e) => e.path)).toEqual(['Out/p.md']);
      await expect(vault.create('Box/new.md', SECRET)).rejects.toThrow(REFUSED);
      await expect(fs.writeText('Box/direct.md', SECRET)).rejects.toThrow(REFUSED);
      expect(await secretIn(fs, 'Box')).toEqual([]);
    });
  }

  for (const locked of [false, true]) {
    it(`${locked ? 'locked' : 'unlocked'}: dot-leading names inside a lock are refused, except the lock's own files`, async () => {
      const { fs, svc, lock } = await setup();
      const lockFile = await fs.readText('Box/.tessera-lock');
      const keyFile = await fs.readText('Box/.tessera-key.age');
      if (locked) await svc.lock(lock.id);
      const attempts: [string, () => Promise<unknown>][] = [
        ['dot file', () => fs.writeText('Box/.hidden.md', SECRET)],
        ['file in a dot folder', () => fs.writeText('Box/.cache/x.md', SECRET)],
        ['plain bytes under a partial name', () => fs.writeBinary('Box/.x.md.age.partial', enc.encode(SECRET))],
        ['plain text under a key file name deeper in', () => fs.writeText('Box/sub/.tessera-key.age', SECRET)],
        ['rename to a dot name', () => fs.rename('Out/p.md', 'Box/.p.md')],
      ];
      for (const [name, run] of attempts) await expect(run(), name).rejects.toThrow(REFUSED);
      expect(await secretIn(fs, 'Box')).toEqual([]);
      await fs.writeText('Box/.tessera-lock', lockFile);
      await fs.writeText('Box/.tessera-key.age', keyFile);
      await fs.writeText('Box/.tessera-key.age.previous', keyFile);
    });
  }

  it('removing encryption still writes its own temporary file', async () => {
    const { fs, svc, lock } = await setup();
    const results = await svc.decryptAll(lock);
    expect(results.filter((r) => r.state === 'failed')).toEqual([]);
    expect(await fs.readText('Box/a.md')).toBe('a');
  });

  it('takes only a structurally valid age file for ciphertext', async () => {
    const { fs, vault, svc, lock } = await setup();
    const real = await fs.readBinary('Box/a.md.age');
    expect(isCiphertext(real)).toBe(true);
    const mac = 'A'.repeat(43);
    const fakes = [
      `age-encryption.org/v1\n${SECRET}\n`,
      `age-encryption.org/v1\n-> X25519 abc\n${SECRET}\n`,
      `age-encryption.org/v1\n--- ${mac}\n${SECRET} ${'x'.repeat(40)}`,
      `age-encryption.org/v1\n-> X25519 abc\n${'A'.repeat(43)}\n--- short\n${SECRET} ${'x'.repeat(40)}`,
      `age-encryption.org/v1\n-> X25519 abc\n${SECRET} not base64\n--- ${mac}\n${'x'.repeat(40)}`,
      `age-encryption.org/v1\n-> X25519 abc\n${'A'.repeat(43)}\n--- ${mac}\ntiny`,
    ];
    for (const f of fakes) expect(isCiphertext(enc.encode(f)), f).toBe(false);
    expect(isCiphertext(real.subarray(0, real.length - 1).slice())).toBe(true);
    expect(isCiphertext('age-encryption.org/v1\n')).toBe(false);
    for (const state of ['unlocked', 'locked']) {
      if (state === 'locked') await svc.lock(lock.id);
      await expect(fs.writeBinary('Box/fake.md.age', enc.encode(fakes[0])), state).rejects.toThrow(REFUSED);
      await expect(fs.writeBinary('Box/fake.bin', enc.encode(fakes[1])), state).rejects.toThrow(REFUSED);
    }
    await expect(vault.create('Box/fake2.bin', enc.encode(fakes[0]))).rejects.toThrow(REFUSED);
    expect(await secretIn(fs, 'Box')).toEqual([]);
  });

  it('the storage guard waits for the first search for locks', async () => {
    const { fs, svc, lock, records } = await setup();
    await svc.lock(lock.id);
    svc.dispose();
    const { svc: later } = await open(fs, records);
    expect(later.locks.size).toBe(0);
    await expect(fs.writeText('Box/early.md', SECRET)).rejects.toThrow(REFUSED);
    await expect(fs.rename('Out/p.md', 'Box/p.md')).rejects.toThrow(REFUSED);
    expect(await secretIn(fs, 'Box')).toEqual([]);
  });

  it('a pinned lock whose lock files were deleted refuses writes before the first search', async () => {
    const { fs, svc, lock, records } = await setup();
    await svc.lock(lock.id);
    svc.dispose();
    await fs.remove('Box/.tessera-lock');
    await fs.remove('Box/.tessera-key.age');
    const { vault } = await open(fs, records);
    await expect(fs.writeText('Box/early.md', SECRET)).rejects.toThrow(REFUSED);
    await expect(vault.create('Box/early2.md', SECRET)).rejects.toThrow(REFUSED);
    expect(await secretIn(fs, 'Box')).toEqual([]);
  });

  it('before the feature loads, storage writes next to a lock wait for it', async () => {
    const { fs, svc, lock, records } = await setup();
    await svc.lock(lock.id);
    svc.dispose();
    const vault = new Vault(fs);
    await vault.load();
    let loads = 0;
    const off = installStartupGuard(vault, async () => {
      loads++;
      new EncryptionService(fs, vault, createCryptoCore(), {}, records);
    });
    await fs.writeText('Out/free.md', 'free');
    await fs.writeText('.tessera/state.json', '{}');
    expect(loads).toBe(0);
    await expect(fs.writeText('Box/early.md', SECRET)).rejects.toThrow(REFUSED);
    expect(loads).toBe(1);
    await expect(fs.writeBinary('Box/early.bin', enc.encode(SECRET))).rejects.toThrow(REFUSED);
    await expect(fs.rename('Out/p.md', 'Box/p.md')).rejects.toThrow(REFUSED);
    expect(await secretIn(fs, 'Box')).toEqual([]);
    off();
  });

  it('before the feature loads, a storage write next to a lock fails when the feature cannot load', async () => {
    const { fs, svc, lock } = await setup();
    await svc.lock(lock.id);
    svc.dispose();
    const vault = new Vault(fs);
    await vault.load();
    installStartupGuard(vault, async () => {});
    await expect(fs.writeText('Box/early.md', SECRET)).rejects.toThrow(/Encryption did not start/);
    await expect(fs.mkdir('Box/sub')).rejects.toThrow(/Encryption did not start/);
    expect(await secretIn(fs, 'Box')).toEqual([]);
  });

  it('an attachment added to an encrypted note is encrypted beside it, never left plain elsewhere', async () => {
    const { fs, vault, svc } = await setup();
    setEncryptedAttachmentFolder((source, folder) => svc.attachmentFolder(source, folder));
    try {
      const files = { attachmentLocation: 'folder', attachmentFolder: 'Files' } as Settings['files'];
      const entry = await saveAttachment(vault, files, 'scan.txt', enc.encode(`${SECRET} scan`), 'Box/a.md.age', 'drop');
      expect(entry.path).toBe('Box/scan.txt.age');
      expect(await secretIn(fs, '')).toEqual(['Out/p.md']);
      // A note with its own lock has no place to encrypt an attachment to.
      await vault.create('Out/solo.md', 'solo');
      const { lock: note } = await svc.createLock('note', 'Out/solo.md.age', 'pw', { hint: '', names: 'visible', logN: FAST });
      await svc.encryptFile(note, 'Out/solo.md');
      await expect(saveAttachment(vault, files, 'scan2.txt', enc.encode(`${SECRET} scan2`), 'Out/solo.md.age', 'drop')).rejects.toThrow(/locked folder/);
      expect((await secretIn(fs, '')).filter((p) => p !== 'Out/p.md')).toEqual([]);
      // A drop onto a folder in the file list names its folder and is no attachment of the open note.
      expect((await saveAttachment(vault, files, 'drop.txt', enc.encode('drop'), 'Box/a.md.age', 'drop', 'Out')).path).toBe('Out/drop.txt');
      // A plain note keeps the configured folder.
      expect((await saveAttachment(vault, files, 'free.txt', enc.encode('free'), 'Out/p.md', 'drop')).path).toBe('Files/free.txt');
    } finally {
      setEncryptedAttachmentFolder(undefined);
    }
  });

  it('writes a payload only when its own encryption produced a real age file', async () => {
    const fs = new MemoryFS('t', { 'Box/a.md': 'a' });
    const vault = new Vault(fs);
    await vault.load();
    let broken = false;
    const { encryptToRecipients } = await import('@/features/encryption/format');
    // A broken encrypt step that hands the text back must never reach the disk.
    const svc = new EncryptionService(fs, vault, createCryptoCore(), {}, memoryRecords(), async (header, data, to) => (broken ? data : encryptToRecipients(to, header, data)));
    await svc.discover();
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    await svc.writeText('Box/a.md.age', 'first');
    broken = true;
    await expect(svc.writeText('Box/a.md.age', SECRET)).rejects.toThrow(/did not produce an encrypted file/);
    expect(await secretIn(fs, '')).toEqual([]);
    broken = false;
    expect((await svc.open('Box/a.md.age')).text).toBe('first');
  });
});
