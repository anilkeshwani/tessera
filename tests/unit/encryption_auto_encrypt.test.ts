import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AutoEncrypter, type AutoEncryptDeps } from '@/features/encryption/autoEncrypt';
import type { FileResult, LockInfo } from '@/features/encryption/service';

const LOCK = { id: 'L', kind: 'folder', root: 'Box' } as unknown as LockInfo;

function harness() {
  const files = new Set<string>();
  let unlocked = true;
  const warnings: { path: string; reason: string }[] = [];
  const encrypted: string[] = [];
  let encrypt: (path: string) => Promise<FileResult> = async (path) => {
    files.delete(path);
    files.add(`${path}.age`);
    encrypted.push(path);
    return { path, state: 'encrypted' };
  };
  const deps: AutoEncryptDeps = {
    lockOf: (p) => (p.startsWith('Box/') ? LOCK : undefined),
    isUnlocked: () => unlocked,
    isEncrypted: (p) => p.endsWith('.age'),
    exists: (p) => files.has(p),
    encryptFile: (_l, p) => encrypt(p),
    warn: (path, reason) => warnings.push({ path, reason }),
  };
  const auto = new AutoEncrypter(deps, 300);
  return {
    auto, files, warnings, encrypted,
    lock: () => (unlocked = false),
    setEncrypt: (fn: typeof encrypt) => (encrypt = fn),
    make: (p: string) => (files.add(p), auto.created(p)),
  };
}

describe('auto-encrypt of files made in an unlocked folder lock', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('encrypts a new file after the delay', async () => {
    const h = harness();
    h.make('Box/a.md');
    expect(h.encrypted).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(h.encrypted).toEqual(['Box/a.md']);
    expect(h.warnings).toEqual([]);
  });

  it('Lock waits for pending encryptions before the key goes', async () => {
    const h = harness();
    h.make('Box/a.md');
    await h.auto.flush('L');
    h.lock();
    expect(h.encrypted).toEqual(['Box/a.md']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.encrypted).toEqual(['Box/a.md']);
    expect(h.auto.pendingCount()).toBe(0);
  });

  it('flags the file with a lasting warning when the key is gone before the delay ends', async () => {
    const h = harness();
    h.make('Box/a.md');
    h.lock();
    await vi.advanceTimersByTimeAsync(300);
    expect(h.encrypted).toEqual([]);
    expect(h.warnings.map((w) => w.path)).toEqual(['Box/a.md']);
  });

  it('flags a file made while the folder is locked', async () => {
    const h = harness();
    h.lock();
    h.make('Box/a.md');
    expect(h.warnings.map((w) => w.path)).toEqual(['Box/a.md']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.encrypted).toEqual([]);
  });

  it('follows a rename during the delay, and forgets a file moved out of the lock', async () => {
    const h = harness();
    h.make('Box/a.md');
    h.files.delete('Box/a.md');
    h.files.add('Box/b.md');
    h.auto.renamed('Box/a.md', 'Box/b.md');
    h.make('Box/c.md');
    h.files.delete('Box/c.md');
    h.files.add('Out/c.md');
    h.auto.renamed('Box/c.md', 'Out/c.md');
    await vi.advanceTimersByTimeAsync(300);
    expect(h.encrypted).toEqual(['Box/b.md']);
    expect(h.warnings).toEqual([]);
  });

  it('encrypts each of two rapid creates once', async () => {
    const h = harness();
    h.make('Box/a.md');
    h.make('Box/b.md');
    h.auto.created('Box/a.md');
    await vi.advanceTimersByTimeAsync(300);
    expect(h.encrypted.sort()).toEqual(['Box/a.md', 'Box/b.md']);
  });

  it('retries a rejected encryption, then warns instead of swallowing the error', async () => {
    const h = harness();
    let calls = 0;
    h.setEncrypt(async () => {
      calls++;
      throw new Error('disk full');
    });
    h.make('Box/a.md');
    await vi.advanceTimersByTimeAsync(300);
    expect(calls).toBe(4);
    expect(h.warnings).toEqual([{ path: 'Box/a.md', reason: 'disk full' }]);
  });

  it('warns on a failed result', async () => {
    const h = harness();
    h.setEncrypt(async (path) => ({ path, state: 'failed', error: 'too large' }));
    h.make('Box/a.md');
    await vi.advanceTimersByTimeAsync(300);
    expect(h.warnings).toEqual([{ path: 'Box/a.md', reason: 'too large' }]);
  });

  it('ignores files outside locks, encrypted files and deleted files', async () => {
    const h = harness();
    h.make('Out/a.md');
    h.make('Box/x.md.age');
    h.make('Box/gone.md');
    h.files.delete('Box/gone.md');
    h.auto.removed('Box/gone.md');
    await vi.advanceTimersByTimeAsync(300);
    expect(h.encrypted).toEqual([]);
    expect(h.warnings).toEqual([]);
  });
});
