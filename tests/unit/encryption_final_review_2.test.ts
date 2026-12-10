import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { purgePlaintext, registerPlaintextPurger } from '@/core/plaintextPurge';
import { Vault } from '@/core/vault';
import { copySecret } from '@/features/encryption/clipboard';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { saveBeforeLock, type LockSaveDeps } from '@/features/encryption/lockSave';
import { EncryptionService, memoryRecords, type DeviceRecords } from '@/features/encryption/service';
import { installStartupGuard } from '@/features/encryption/startupGuard';

const FAST = 10;
const SECRET = 'Otterplaintext5521';
const REFUSED = /Tessera does not write unencrypted files into a locked folder/;

async function open(fs: MemoryFS, records: DeviceRecords) {
  const vault = new Vault(fs);
  await vault.load();
  return { vault, svc: new EncryptionService(fs, vault, createCryptoCore(), {}, records) };
}

async function setup(fs = new MemoryFS('t', { 'Box/a.md': 'a', 'Out/p.md': 'p' })) {
  const records = memoryRecords();
  const { vault, svc } = await open(fs, records);
  await svc.discover();
  const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
  await svc.encryptAll(lock);
  return { fs, vault, svc, lock, records };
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('final review, second pass', { timeout: 60_000 }, () => {
  it('purging plaintext fails when one cache cannot erase its copy', async () => {
    const off = registerPlaintextPurger(async () => {
      throw new Error('store is busy');
    });
    try {
      await expect(purgePlaintext('N/a.md')).rejects.toThrow(/store is busy/);
    } finally {
      off();
    }
    await expect(purgePlaintext('N/a.md')).resolves.toBeUndefined();
  });

  it('a note whose cached plaintext cannot be erased stays plain and is reported', async () => {
    const fs = new MemoryFS('t', { 'Box/a.md': SECRET });
    const vault = new Vault(fs);
    await vault.load();
    const svc = new EncryptionService(fs, vault, createCryptoCore(), { moved: async () => { throw new Error('store is busy'); } }, memoryRecords());
    await svc.discover();
    const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    const results = await svc.encryptAll(lock);
    expect(results).toMatchObject([{ path: 'Box/a.md', state: 'failed' }]);
    expect(results[0].error).toMatch(/store is busy/);
    expect(await fs.readText('Box/a.md')).toBe(SECRET);
    expect(await fs.stat('Box/a.md.age')).toBeNull();
  });

  it('a folder that cannot be listed stops the search for locks, and writes wait until it works', async () => {
    const { fs, svc, lock, records } = await setup();
    await svc.lock(lock.id);
    svc.dispose();
    const list = fs.list.bind(fs);
    let broken = true;
    fs.list = (p: string) => (broken && p === 'Box' ? Promise.reject(Object.assign(new Error('EIO: disk busy'), { code: 'EIO' })) : list(p));
    const { vault, svc: later } = await open(fs, records);
    await expect(later.discover()).rejects.toThrow(/EIO/);
    await expect(vault.create('Out/free.md', 'free')).rejects.toThrow(/EIO/);
    broken = false;
    await expect(vault.create('Box/new.md', SECRET)).rejects.toThrow(REFUSED);
    await vault.create('Out/free.md', 'free');
    expect(later.locks.size).toBe(1);
  });

  it('unreadable device records stop the search only when the vault holds encrypted files', async () => {
    const { fs, svc, lock, records } = await setup();
    await svc.lock(lock.id);
    svc.dispose();
    const bad: DeviceRecords = { ...records, pins: () => Promise.reject(new Error('records unreadable')) };
    const { vault, svc: later } = await open(fs, bad);
    await expect(later.discover()).rejects.toThrow(/records unreadable/);
    await expect(vault.create('Out/free.md', 'free')).rejects.toThrow(/records unreadable/);
    // A vault without any encrypted file has nothing a pin could protect, so it keeps working.
    const plainFs = new MemoryFS('plain', { 'Notes/a.md': 'a' });
    const { vault: plainVault, svc: plainSvc } = await open(plainFs, bad);
    await plainSvc.discover();
    await plainVault.create('Notes/b.md', 'b');
    expect(await plainFs.readText('Notes/b.md')).toBe('b');
  });

  it('the startup guard knows pinned lock folders before the feature loads', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
    const { fs, svc, lock, records } = await setup();
    await svc.lock(lock.id);
    svc.dispose();
    await fs.remove('Box/.tessera-lock');
    await fs.remove('Box/.tessera-key.age');
    const vault = new Vault(fs);
    await vault.load();
    let loads = 0;
    installStartupGuard(vault, async () => {
      loads++;
      new EncryptionService(fs, vault, createCryptoCore(), {}, records);
    });
    await fs.writeText('Out/free.md', 'free');
    expect(loads).toBe(0);
    await expect(fs.writeText('Box/early.md', SECRET)).rejects.toThrow(REFUSED);
    expect(loads).toBe(1);
    const vault2 = new Vault(fs);
    await vault2.load();
    installStartupGuard(vault2, async () => {});
    await expect(vault2.create('Box/early2.md', SECRET)).rejects.toThrow(/Encryption did not start/);
    expect(await secretIn(fs, 'Box')).toEqual([]);
  });

  const deps = (over: Partial<LockSaveDeps> = {}) => {
    const notices: string[] = [];
    const d: LockSaveDeps = { flush: async () => {}, text: () => SECRET, keep: async (p) => `${p} (unsaved)`, notice: (m) => void notices.push(m), name: (p) => p, ...over };
    return { d, notices };
  };

  it('a manual lock stays open when a note cannot be saved', async () => {
    const { d, notices } = deps({ flush: async (p) => { if (p === 'Box/a.md.age') throw new Error('disk full'); } });
    let kept = 0;
    d.keep = async () => { kept++; return 'x'; };
    expect(await saveBeforeLock(['Box/b.md.age', 'Box/a.md.age'], d, true)).toBe(false);
    expect(kept).toBe(0);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/stays unlocked/);
    expect(await saveBeforeLock(['Box/b.md.age'], d, true)).toBe(true);
  });

  it('an automatic lock keeps the unsaved text as an encrypted copy, then locks', async () => {
    const kept: [string, string][] = [];
    const { d, notices } = deps({ flush: async () => { throw new Error('changed on disk'); }, keep: async (p, t) => { kept.push([p, t]); return 'Box/a (unsaved).md.age'; } });
    expect(await saveBeforeLock(['Box/a.md.age'], d, false)).toBe(true);
    expect(kept).toEqual([['Box/a.md.age', SECRET]]);
    expect(notices[0]).toMatch(/encrypted copy/);
    const lost = deps({ flush: async () => { throw new Error('disk full'); }, keep: async () => { throw new Error('disk full'); } });
    expect(await saveBeforeLock(['Box/a.md.age'], lost.d, false)).toBe(true);
    expect(lost.notices[0]).toMatch(/could not be saved/);
  });

  it('the unsaved copy of a locked note is ciphertext under the same lock', async () => {
    const { fs, svc, lock } = await setup();
    const copy = await svc.keepUnsaved('Box/a.md.age', `${SECRET} unsaved`);
    expect(copy).toMatch(/^Box\/a \(conflict unsaved[^/]*\)\.md\.age$/);
    expect(await secretIn(fs, '')).toEqual([]);
    expect((await svc.open(copy)).text).toBe(`${SECRET} unsaved`);
    expect(svc.lockOf(copy)?.id).toBe(lock.id);
    // A note with its own lock: the copy shares that lock.
    await svc.vault.create('Out/solo.md', 'solo');
    const { lock: note } = await svc.createLock('note', 'Out/solo.md.age', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptFile(note, 'Out/solo.md');
    const soloCopy = await svc.keepUnsaved('Out/solo.md.age', `${SECRET} solo`);
    expect(svc.lockOf(soloCopy)?.id).toBe(note.id);
    expect((await svc.open(soloCopy)).text).toBe(`${SECRET} solo`);
    expect(await secretIn(fs, '')).toEqual([]);
  });

  it('clears a copied secret from the clipboard after a delay, unless something else was copied', async () => {
    vi.useFakeTimers();
    let board = '';
    const clip = { writeText: async (t: string) => void (board = t), readText: async () => board };
    await copySecret('AGE-SECRET-KEY-PQ-1X', clip, 60_000);
    expect(board).toBe('AGE-SECRET-KEY-PQ-1X');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(board).toBe('');
    await copySecret('AGE-SECRET-KEY-PQ-1X', clip, 60_000);
    board = 'something else';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(board).toBe('something else');
    // Where the clipboard cannot be read, Tessera cannot tell and leaves it alone.
    let reads = 0;
    const blind = { writeText: async (t: string) => void (board = t), readText: async () => (reads++, board) };
    await copySecret('AGE-SECRET-KEY-PQ-1X', blind, 60_000, async () => false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(board).toBe('AGE-SECRET-KEY-PQ-1X');
    // Reading without permission would raise a browser prompt a minute after the click.
    expect(reads).toBe(0);
  });

  it('a lock that lands while a save is in flight leaves ciphertext, old or new', async () => {
    const { fs, svc, lock } = await setup();
    await svc.writeText('Box/a.md.age', 'old text');
    const save = svc.writeText('Box/a.md.age', `${SECRET} new`).then(() => 'saved', () => 'refused');
    await svc.lock(lock.id);
    const outcome = await save;
    expect(await secretIn(fs, '')).toEqual([]);
    await svc.unlock(lock.id, 'pw');
    expect((await svc.open('Box/a.md.age')).text).toBe(outcome === 'saved' ? `${SECRET} new` : 'old text');
  });

  it('two windows on one vault: locking in one leaves the other working, and neither writes plaintext', async () => {
    const { fs, svc: a, lock, records } = await setup();
    const { vault: vaultB, svc: b } = await open(fs, records);
    await b.discover();
    await b.unlock(lock.id, 'pw');
    await a.lock(lock.id);
    await b.writeText('Box/a.md.age', `${SECRET} from the other window`);
    await expect(a.open('Box/a.md.age')).rejects.toThrow();
    await expect(a.vault.create('Box/plain.md', SECRET)).rejects.toThrow(REFUSED);
    const made = await vaultB.create('Box/new.md', `${SECRET} new`);
    expect(made.path).toBe('Box/new.md.age');
    expect(await secretIn(fs, '')).toEqual([]);
    await a.unlock(lock.id, 'pw');
    expect((await a.open('Box/a.md.age')).text).toBe(`${SECRET} from the other window`);
  });
});
