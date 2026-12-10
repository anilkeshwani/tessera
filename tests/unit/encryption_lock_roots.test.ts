import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { EncryptionService, memoryRecords } from '@/features/encryption/service';

// On the desktop the main process refuses symlinked writes into locks it knows. The renderer sends
// every lock, folder and note, and writes wait until the main process has acknowledged the list.

const FAST = 10;
type Sent = { kind: 'folder' | 'note'; root: string }[];

async function setup(answer: (locks: Sent) => Promise<void>) {
  const fs = new MemoryFS('t', { 'Box/a.md': 'a', 'Ideas/Plans.md': 'p', 'Out/x.md': 'x' });
  const sent: Sent[] = [];
  Object.assign(fs, {
    setLockRoots: (locks: Sent) => {
      sent.push(locks);
      return answer(locks);
    },
  });
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore(), {}, memoryRecords());
  await svc.discover();
  return { fs, vault, svc, sent };
}

describe('lock roots sent to the main process', { timeout: 60_000 }, () => {
  it('include note locks as well as folder locks', async () => {
    const { svc, sent } = await setup(async () => {});
    await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.createLock('note', 'Ideas/Plans.md.age', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.vault.create('Out/y.md', 'wait for the last send');
    expect(sent.at(-1)).toEqual([
      { kind: 'folder', root: 'Box' },
      { kind: 'note', root: 'Ideas/Plans.md.age' },
    ]);
  });

  it('a failed send is tried again, and writes wait for it', async () => {
    let fail = 1;
    const { svc, vault, sent } = await setup(async () => {
      if (fail-- > 0) throw new Error('main process busy');
    });
    await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await vault.create('Out/y.md', 'after the retry');
    expect(sent.length).toBeGreaterThanOrEqual(2);
    expect(vault.exists('Out/y.md')).toBe(true);
  });

  it('while the main process does not acknowledge the locks, writes are refused', async () => {
    const { svc, vault, fs } = await setup(async (locks) => {
      if (locks.length) throw new Error('main process unreachable');
    });
    await svc.createLock('folder', 'Box', 'pw', { hint: '', names: 'visible', logN: FAST });
    await expect(vault.create('Out/y.md', 'plain')).rejects.toThrow(/main process unreachable/);
    await expect(fs.writeText('Out/z.md', 'plain')).rejects.toThrow(/main process unreachable/);
    expect(await fs.stat('Out/y.md')).toBeNull();
  });
});
