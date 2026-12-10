import { writeFromOutside } from '@/core/fs/writeGuard';
import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { EncryptionService, memoryRecords } from '@/features/encryption/service';

// The write lands at exactly the path the guard checked, and a lock that cannot be looked for
// blocks the write instead of letting it through.

const FAST = 10;
const SECRET = 'Zebraplaintext4417';
const dec = new TextDecoder();
const AGE = 'age-encryption.org/v1\n';

async function setup() {
  const fs = new MemoryFS('t', { 'Box/a.md': 'a', 'Café/b.md': 'b', 'Out/p.md': `${SECRET} p`, 'Out/q.md': `${SECRET} q` });
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore(), {}, memoryRecords());
  await svc.discover();
  for (const root of ['Box', 'Café']) {
    const { lock } = await svc.createLock('folder', root, 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
  }
  // A plain file a sync tool put inside the lock: flagged.
  await writeFromOutside(fs, 'Box/flag.md', () => fs.writeText('Box/flag.md', 'from a sync tool'));
  vault.applyExternalChanges([{ type: 'create', path: 'Box/flag.md', stat: (await fs.stat('Box/flag.md'))! }]);
  return { fs, vault, svc };
}

async function files(fs: MemoryFS): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.list(dir)) {
      if (e.stat.type === 'folder') await walk(e.path);
      else out.push(e.path);
    }
  };
  await walk('');
  return out.sort();
}

const isAge = async (fs: MemoryFS, p: string) => dec.decode((await fs.readBinary(p)).subarray(0, AGE.length)) === AGE;

describe('the write goes where the guard looked', { timeout: 60_000 }, () => {
  it('create, modify, rename and copy with a spelling that differs from the vault’s land on the lock’s own spelling, as ciphertext', async () => {
    const { fs, vault } = await setup();
    const before = new Set(await files(fs));
    await vault.create('BOX/created.md', `${SECRET} created`);
    await vault.modify('Café/modified.md', `${SECRET} modified`);
    await vault.rename('Out/p.md', 'Out/../box/./renamed.md');
    await vault.create('Box//copied.md', await vault.readBinary('Out/q.md'));
    const added = (await files(fs)).filter((p) => !before.has(p));
    expect(added).toEqual(['Box/copied.md.age', 'Box/created.md.age', 'Box/renamed.md.age', 'Café/modified.md.age']);
    for (const p of added) expect(await isAge(fs, p), p).toBe(true);
  });

  it('editing a flagged plain file through another spelling rewrites that file and makes no second one', async () => {
    const { fs, vault } = await setup();
    await vault.modify('box/FLAG.md', 'edited');
    expect(await fs.readText('Box/flag.md')).toBe('edited');
    expect((await files(fs)).filter((p) => /flag/i.test(p))).toEqual(['Box/flag.md']);
  });

  it('moving a flagged plain file inside its lock through another spelling keeps it under the lock’s spelling', async () => {
    const { fs, vault } = await setup();
    await vault.rename('Box/flag.md', 'box/moved.md');
    expect((await files(fs)).filter((p) => /flag|moved/i.test(p))).toEqual(['Box/moved.md']);
  });

  it('a lock file that cannot be checked at startup blocks the write and names the error', async () => {
    const { fs } = await setup();
    const stat = fs.stat.bind(fs);
    fs.stat = (p: string) => (/\.tessera-(lock|key)/.test(p) ? Promise.reject(Object.assign(new Error('EIO: disk busy'), { code: 'EIO' })) : stat(p));
    const vault = new Vault(fs);
    await vault.load();
    new EncryptionService(fs, vault, createCryptoCore(), {}, memoryRecords());
    await expect(vault.create('Box/early.md', `${SECRET} early`)).rejects.toThrow(/EIO/);
    expect(await fs.stat('Box/early.md')).toBeNull();
  });

  it('the guard installed before the feature loads also refuses when a lock file cannot be checked', async () => {
    const { fs } = await setup();
    const stat = fs.stat.bind(fs);
    fs.stat = (p: string) => (/\.tessera-(lock|key)/.test(p) ? Promise.reject(Object.assign(new Error('EIO: disk busy'), { code: 'EIO' })) : stat(p));
    const vault = new Vault(fs);
    await vault.load();
    const { installStartupGuard } = await import('@/features/encryption/startupGuard');
    installStartupGuard(vault, async () => {});
    await expect(vault.create('Box/early.md', `${SECRET} early`)).rejects.toThrow(/EIO/);
    expect(await fs.stat('Box/early.md')).toBeNull();
  });
});
