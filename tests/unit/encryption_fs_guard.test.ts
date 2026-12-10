import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { EncryptionService, memoryRecords } from '@/features/encryption/service';

// Code that writes to the vault's storage directly, below Vault, must not put plaintext in a lock
// either. The service guards the shared storage object itself; only ciphertext, the lock's own
// files and writes marked as coming from outside (the Git sync) get through.

const FAST = 10;
const SECRET = 'Zebraplaintext4417';
const enc = new TextEncoder();

async function setup(names: 'visible' | 'hidden' = 'visible') {
  const fs = new MemoryFS('t', { 'Box/a.md': 'a', 'Out/p.md': `${SECRET} p` });
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore(), {}, memoryRecords());
  await svc.discover();
  const { lock } = await svc.createLock('folder', 'Box', 'pw', { hint: '', names, logN: FAST });
  await svc.encryptAll(lock);
  return { fs, vault, svc, lock };
}

async function secretOnDiskInBox(fs: MemoryFS): Promise<string[]> {
  const hits: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.list(dir)) {
      if (e.stat.type === 'folder') await walk(e.path);
      else if (new TextDecoder().decode(await fs.readBinary(e.path)).includes(SECRET)) hits.push(e.path);
    }
  };
  await walk('Box');
  return hits;
}

describe('the storage below the vault refuses plaintext inside a lock', { timeout: 60_000 }, () => {
  for (const locked of [false, true]) {
    it(`${locked ? 'locked' : 'unlocked'}: direct text, binary and rename writes in any spelling are refused`, async () => {
      const { fs, svc, lock } = await setup();
      if (locked) await svc.lock(lock.id);
      const attempts: [string, () => Promise<unknown>][] = [
        ['writeText', () => fs.writeText('Box/direct.md', `${SECRET} text`)],
        ['writeText in another case', () => fs.writeText('box/direct2.md', `${SECRET} text`)],
        ['writeText through a dot-dot segment', () => fs.writeText('Out/../Box/direct3.md', `${SECRET} text`)],
        ['writeBinary', () => fs.writeBinary('Box/direct.pdf', enc.encode(`${SECRET} bin`))],
        ['rename of a plain file in', () => fs.rename('Out/p.md', 'Box/p.md')],
      ];
      for (const [name, run] of attempts) await expect(run(), name).rejects.toThrow(/Tessera does not write unencrypted files into a locked folder/);
      expect(await secretOnDiskInBox(fs)).toEqual([]);
      expect(await fs.readText('Out/p.md')).toBe(`${SECRET} p`);
    });
  }

  it('lets through ciphertext, lock files and renames inside the lock, and no other dot file', async () => {
    const { fs, vault, svc, lock } = await setup();
    const ct = await fs.readBinary('Box/a.md.age');
    await fs.writeBinary('Box/copy.md.age', ct);
    await fs.rename('Box/copy.md.age', 'Box/copy2.md.age');
    await fs.writeText('Box/.tessera-lock', await fs.readText('Box/.tessera-lock'));
    await fs.writeText('Out/free.md', 'outside any lock');
    await svc.lock(lock.id);
    // A dot name is no exemption: only the lock's own files pass.
    await expect(fs.writeText('Box/.notes-cache', 'plain')).rejects.toThrow(/Tessera does not write unencrypted files into a locked folder/);
    expect(vault.exists('Box/a.md.age')).toBe(true);
  });

  it('a hidden-names lock gets no folder from below the vault', async () => {
    const { fs } = await setup('hidden');
    await expect(fs.mkdir('Box/Trips')).rejects.toThrow(/hides its file names/);
    expect(await fs.stat('Box/Trips')).toBeNull();
  });

  it('an encrypted file put back from the trash keeps its place', async () => {
    const { fs, vault } = await setup();
    const recovery = await vault.delete('Box/a.md.age', 'vault');
    await vault.restoreTrash(recovery!, 'Box/a.md.age');
    expect(vault.exists('Box/a.md.age')).toBe(true);
  });

  it('a write marked as coming from outside (the Git sync) lands and is flagged', async () => {
    const { fs, vault, svc, lock } = await setup();
    const { writeFromOutside } = await import('@/core/fs/writeGuard');
    await svc.lock(lock.id);
    await writeFromOutside(fs, 'Box/synced.md', () => fs.writeText('Box/synced.md', 'from another device'));
    vault.applyExternalChanges([{ type: 'create', path: 'Box/synced.md', stat: (await fs.stat('Box/synced.md'))! }]);
    expect(svc.unencrypted(svc.folderLock('Box')!)).toContain('Box/synced.md');
    // The exemption covers that one write only.
    await expect(fs.writeText('Box/synced.md', `${SECRET} later`)).rejects.toThrow(/locked folder/);
  });

  it('removing the lock still writes the plain files back', async () => {
    const { fs, svc, lock } = await setup();
    await svc.decryptAll(lock);
    expect(await fs.readText('Box/a.md')).toBe('a');
  });

  it('disposing the service gives the storage its own methods back', async () => {
    const { fs, svc } = await setup();
    svc.dispose();
    await fs.writeText('Box/after-dispose.md', 'plain');
    expect(await fs.readText('Box/after-dispose.md')).toBe('plain');
  });
});
