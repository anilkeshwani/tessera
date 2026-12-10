import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { EncryptionService, memoryRecords, type LockChannel, type LockMessage, type ServiceHooks } from '@/features/encryption/service';

// Two windows on one vault: each has its own storage object, vault, keys and device records view,
// and they share the disk and a message channel.

const FAST = 10;
const SECRET = 'Lynxplaintext8830';
const REFUSED = /Tessera does not write unencrypted files into a locked folder/;

function hub() {
  const subs = new Set<(m: LockMessage) => void>();
  const sent: LockMessage[] = [];
  const join = (): LockChannel => {
    let mine: ((m: LockMessage) => void) | undefined;
    return {
      post(m) {
        sent.push(m);
        for (const s of subs) if (s !== mine) queueMicrotask(() => s(structuredClone(m)));
      },
      on(fn) {
        mine = fn;
        subs.add(fn);
        return () => subs.delete(fn);
      },
    };
  };
  return { join, sent };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

async function twoWindows(hooksB: ServiceHooks = {}) {
  const disk = new MemoryFS('t', { 'Box/a.md': 'a', 'Out/p.md': 'p' });
  const h = hub();
  // Both windows read the same device records, as they share one IndexedDB.
  const records = memoryRecords();
  const open = async (hooks: ServiceHooks) => {
    // A window's own storage object over the shared disk.
    const fs = Object.create(disk) as MemoryFS;
    const vault = new Vault(fs);
    await vault.load();
    const svc = new EncryptionService(fs, vault, createCryptoCore(), hooks, records, undefined, h.join());
    await svc.discover();
    return { fs, vault, svc };
  };
  const a = await open({});
  const b = await open(hooksB);
  await settle();
  return { disk, a, b, sent: h.sent };
}

describe('two windows on one vault', { timeout: 60_000 }, () => {
  it('a lock made in one window is known to the other before its first file is written', async () => {
    const { disk, a, b } = await twoWindows();
    const write = b.fs.writeText.bind(b.fs) as (...args: unknown[]) => ReturnType<MemoryFS['writeText']>;
    const knownAtFirstWrite: boolean[] = [];
    b.fs.writeText = ((...args: unknown[]) => {
      knownAtFirstWrite.push(!!a.svc.lockOf('Box/x.md'));
      return write(...args);
    }) as MemoryFS['writeText'];
    const { lock } = await b.svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    expect(knownAtFirstWrite[0]).toBe(true);
    await expect(a.vault.create('Box/plain.md', SECRET)).rejects.toThrow(REFUSED);
    await expect(a.fs.writeText('Box/direct.md', SECRET)).rejects.toThrow(REFUSED);
    await b.svc.encryptAll(lock);
    await settle();
    // The other window now holds the real lock, locked: it asks for the password itself.
    const seen = a.svc.folderLock('Box')!;
    expect(seen.lockFile.lock).toBe(lock.lockFile.lock);
    expect(seen.missing).toBeFalsy();
    expect(a.svc.isUnlocked(seen.id)).toBe(false);
    expect((await disk.list('Box')).map((e) => e.path).filter((p) => /plain|direct/.test(p))).toEqual([]);
  });

  it('locking in one window locks the other through its own lock path; unlocking shares nothing', async () => {
    const asked: string[] = [];
    let bSvc: EncryptionService | undefined;
    const { a, b, sent } = await twoWindows({
      lockRequested: async (id) => {
        asked.push(id);
        await bSvc!.lock(id, true);
      },
    });
    bSvc = b.svc;
    const { lock } = await a.svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await a.svc.encryptAll(lock);
    await settle();
    expect(b.svc.isUnlocked(lock.id)).toBe(false);
    await b.svc.unlock(lock.id, 'pw');
    await settle();
    expect(a.svc.isUnlocked(lock.id)).toBe(true);
    await a.svc.lock(lock.id);
    await settle();
    expect(asked).toEqual([lock.id]);
    expect(b.svc.isUnlocked(lock.id)).toBe(false);
    await expect(b.svc.open('Box/a.md.age')).rejects.toThrow();
    // Unlocking in one window leaves the other locked.
    await a.svc.unlock(lock.id, 'pw');
    await settle();
    expect(b.svc.isUnlocked(lock.id)).toBe(false);
    const wire = JSON.stringify(sent);
    expect(wire).not.toContain('AGE-SECRET-KEY');
    expect(wire).not.toMatch(/"pw"|password|recipient|identity/i);
    expect(new Set(sent.map((m) => m.t))).toEqual(new Set(['hello', 'here', 'add', 'ack', 'changed', 'lock']));
  });

  it('Lock all in one window locks every lock in the other, and removing a lock frees the folder there', async () => {
    const { a, b } = await twoWindows();
    const { lock } = await a.svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await a.svc.encryptAll(lock);
    await settle();
    await b.svc.unlock(lock.id, 'pw');
    await a.svc.lockAll();
    await settle();
    expect(b.svc.isUnlocked(lock.id)).toBe(false);
    await a.svc.unlock(lock.id, 'pw');
    await a.svc.decryptAll(a.svc.folderLock('Box')!);
    await settle();
    expect(b.svc.locks.size).toBe(0);
    await b.vault.applyExternalChanges([]);
    await b.fs.writeText('Box/free.md', 'plain again');
  });
});
