import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { EncryptionService } from '@/features/encryption/service';

/**
 * Writes a small locked vault for the `encryption-interop` CI job, which decrypts it with the
 * reference `age` binary. Runs only when TESSERA_AGE_FIXTURE_DIR is set.
 */
const out = process.env.TESSERA_AGE_FIXTURE_DIR;

describe.skipIf(!out)('age command-line fixture', () => {
  it('writes a folder lock, a note lock and the recovery keys', async () => {
    const fs = new MemoryFS('fixture', { 'Journal/2026-12-09.md': '# Wednesday\n\nInterop text.\n', 'Journal/scan.bin': '\u0000\u0001binary\n', 'Ideas/Plans.md': 'Plans text\n' });
    const vault = new Vault(fs);
    await vault.load();
    const svc = new EncryptionService(fs, vault, createCryptoCore());
    const folder = await svc.createLock('folder', 'Journal', 'interop password', { hint: '', names: 'visible' });
    await svc.encryptAll(folder.lock);
    const note = await svc.createLock('note', 'Ideas/Plans.md.age', 'interop password', { hint: '', names: 'visible' });
    expect((await svc.encryptFile(note.lock, 'Ideas/Plans.md')).state).toBe('encrypted');
    for (const dir of ['', 'Journal', 'Ideas']) {
      mkdirSync(join(out!, dir), { recursive: true });
      for (const e of await fs.list(dir)) if (e.stat.type === 'file') writeFileSync(join(out!, e.path), await fs.readBinary(e.path));
    }
    writeFileSync(join(out!, 'journal-recovery.txt'), folder.recoveryKey + '\n');
    writeFileSync(join(out!, 'plans-recovery.txt'), note.recoveryKey + '\n');
  });
});
