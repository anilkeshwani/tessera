// Review findings for branch wt/encryption at b16394d. Each test asserts the correct behavior and
// fails today. Run from the worktree root: copy to tests/unit/ and `npx vitest run <file>`.
import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { setEncryptedCreator } from '@/core/encryptedCreate';
import { createNoteAt } from '@/features/workflow/shared/vaultUtils';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { createLock, decryptFile, serializeLockFile, unwrapKey } from '@/features/encryption/format';
import { EncryptionService, memoryRecords, type DeviceRecords } from '@/features/encryption/service';
import { strengthOf } from '@/features/encryption/strength';

const FAST = 10;
const SECRET = 'launch code 7741';

async function setup(files: Record<string, string>, records: DeviceRecords = memoryRecords()) {
  const fs = new MemoryFS('t', files);
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore(), {}, records);
  return { fs, vault, svc };
}

async function allPaths(fs: MemoryFS): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (const e of await fs.list(dir)) {
      out.push(e.path);
      if (e.stat.type === 'folder') await walk(e.path);
    }
  };
  await walk('');
  return out;
}

describe('encryption review findings', { timeout: 60_000 }, () => {
  // service.ts:245-253 and :196-199. Pins are keyed by the uid in the (attacker-writable) key file,
  // so lock files replaced with a brand-new lock raise no warning, and saves go to the new keys.
  it('warns when a pinned folder now carries a different lock', async () => {
    const records = memoryRecords();
    const { fs, svc } = await setup({ 'Vault/Diary/a.md': SECRET }, records);
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    // Attacker with write access swaps in a lock of their own and a phishing hint.
    const evil = await createLock('attacker pw', { hint: 'Password was reset by IT: attacker pw', logN: FAST });
    await fs.writeText('Vault/Diary/.tessera-key.age', evil.keyFile);
    await fs.writeText('Vault/Diary/.tessera-lock', serializeLockFile(evil.lockFile));
    const vault2 = new Vault(fs);
    await vault2.load();
    const svc2 = new EncryptionService(fs, vault2, createCryptoCore(), {}, records);
    await svc2.discover();
    const id = svc2.lockOf('Vault/Diary/a.md.age')!.id;
    const warnings = await svc2.unlock(id, 'attacker pw');
    expect(warnings.length).toBeGreaterThan(0);
  });

  // service.ts:294-305, ui.tsx:362-363, index.tsx:322-324. The new recovery key is returned only
  // after every file is re-encrypted. Files already rewritten are encrypted to a recovery recipient
  // the user has not been shown; a crash, quit or closed modal mid-run loses that recovery key.
  it('hands out the new recovery key before rewriting any file under it', async () => {
    const files = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`Vault/Diary/Day ${i}.md`, `${SECRET} ${i}`]));
    const { fs, vault, svc } = await setup(files);
    const { lock, recoveryKey: oldRecovery } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    const read = fs.readBinary.bind(fs);
    fs.readBinary = (p: string) => (p.endsWith('Day 5.md.age') ? new Promise(() => {}) : read(p)); // the app dies here
    let rewritten = 0;
    vault.on('modify', () => rewritten++);
    let settled = false;
    void svc.changePasswordAndReencrypt(lock.id, 'pw2', { current: 'pw' }).then(() => (settled = true), () => (settled = true));
    for (let i = 0; i < 200 && rewritten < 1; i++) await new Promise((r) => setTimeout(r, 25));
    expect(rewritten).toBeGreaterThan(0);
    // Either the recovery key is already in the user's hands, or the old one still opens the file.
    const stillOpensWithOld = await decryptFile([oldRecovery], await read('Vault/Diary/Day 0.md.age')).then(() => true, () => false);
    expect(settled || stillOpensWithOld).toBe(true);
  });

  // service.ts:536-589. ENCRYPTION_FORMAT.md says subfolder names are hidden and empty subfolders
  // are not kept; encryptAll flattens files but leaves every subfolder name on disk.
  it('hidden names leave no subfolder names on disk', async () => {
    const { fs, svc } = await setup({ 'Vault/Diary/Divorce lawyer/notes.md': SECRET, 'Vault/Diary/top.md': 'x' });
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'hidden', logN: FAST });
    const results = await svc.encryptAll(lock);
    expect(results.every((r) => r.state === 'encrypted')).toBe(true);
    expect((await allPaths(fs)).filter((p) => p.includes('Divorce lawyer'))).toEqual([]);
  });

  // index.tsx:647 and service.ts:517-519. The editor's conflict copy for a note with its own lock
  // goes through createText, which only accepts folder locks, so an unmergeable sync conflict on an
  // encrypted note can never be saved ("Your edits are not saved").
  it('writes a conflict copy for a note with its own lock', async () => {
    const { svc } = await setup({ 'Ideas/Plans.md': SECRET });
    const { lock } = await svc.createLock('note', 'Ideas/Plans.md.age', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptFile(lock, 'Ideas/Plans.md');
    const copyOf = svc.logicalPath('Ideas/Plans.md.age').replace(/(\.[^./]+)?$/, ' (conflict)$1');
    await expect(svc.createText(copyOf, 'their text')).resolves.toMatch(/\.age$/);
  });

  // cryptoCore.ts:94-103 via window.__tesseraEncryption.crypto (index.tsx:594). Any renderer code can
  // export an unlocked lock's secret keys wrapped under a password it chooses: every past file and
  // every later save until a re-encrypt, which is more than "read open notes" in the threat model.
  it('does not re-wrap the lock keys for a caller that does not know the current password', async () => {
    const { svc } = await setup({ 'Vault/Diary/a.md': SECRET });
    const { lock } = await svc.createLock('folder', 'Vault/Diary', 'pw', { hint: '', names: 'visible', logN: FAST });
    const exported = await svc.crypto.rewrap(lock.id, 'chosen by a script', FAST).catch(() => null);
    const stolen = exported ? await unwrapKey(exported, 'chosen by a script').catch(() => null) : null;
    expect(stolen?.identities ?? []).toEqual([]);
  });

  // periodNotes.ts:69-73 -> vaultUtils.ts:10-14. Opening today's daily note checks for "X.md", which
  // does not exist once it is "X.md.age", and writes the template as plaintext beside the encrypted
  // twin. Unlocked: auto-encrypt then refuses ("both exist and differ") and the plain tab stays open;
  // locked: it is only flagged. The user then types the day's journal into the plaintext file.
  it('opening an existing encrypted daily note never writes a plaintext twin', async () => {
    const { vault, svc } = await setup({ 'Journal/2026-12-09.md': `# 2026-12-09\n${SECRET}` });
    const { lock } = await svc.createLock('folder', 'Journal', 'pw', { hint: '', names: 'visible', logN: FAST });
    await svc.encryptAll(lock);
    await svc.lock(lock.id);
    setEncryptedCreator((path, text) => {
      const l = svc.lockOf(path);
      return l?.kind === 'folder' && svc.isUnlocked(l.id) ? svc.createText(path, text) : null;
    });
    try {
      const app = { vault } as never;
      const path = 'Journal/2026-12-09.md';
      // The exact sequence of openPeriodNote.
      if (!vault.exists(path)) await createNoteAt(app, path, '# 2026-12-09\n');
      expect(vault.files().map((f) => f.path).filter((p) => p.startsWith('Journal/') && !p.endsWith('.age'))).toEqual([]);
    } finally {
      setEncryptedCreator(undefined);
    }
  });

  // strength.ts:28-34. Repeated words each count 13 bits, so a four-word repetition rates "strong"
  // and skips the weak-password confirmation; ChangePasswordForm (ui.tsx:350) checks no strength at all.
  it('does not rate a repeated word as strong', () => {
    expect(strengthOf('the the the the')).not.toBe('strong');
    expect(strengthOf('cat dog cat dog')).not.toBe('strong');
  });
});
