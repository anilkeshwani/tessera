import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { createCryptoCore } from '@/features/encryption/cryptoCore';
import { encodeHeader } from '@/features/encryption/format';
import { EncryptionService } from '@/features/encryption/service';

// Runs the commands of "Decrypting without Tessera" in docs/ENCRYPTION_FORMAT.md with the real age
// binary, and the reverse: a file stock age encrypts to a lock's recipients opens in Tessera.
// Skips when age is not installed. The password below is a test fixture.

const AGE = ['/opt/homebrew/bin/age', '/usr/local/bin/age', '/usr/bin/age'].find(existsSync) ?? (spawnSync('which', ['age']).stdout?.toString().trim() || '');
const PASSWORD = 'interop fixture password';
const NEW_PASSWORD = 'interop fixture password two';
const work = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'tessera-age-'));
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** age reads a passphrase only from a terminal; `script` gives it one. Linux and BSD spell it differently. */
function withPassword(password: string, args: string[]): void {
  const cmd = [AGE, ...args];
  // BSD script refuses a socket on stdin, which is what Node's "pipe" is, so the password comes from a file.
  const pwFile = join(work, 'password.txt');
  writeFileSync(pwFile, `${password}\n`);
  const fd = openSync(pwFile, 'r');
  const stdio: ['pipe' | number, 'pipe', 'pipe'] = [fd, 'pipe', 'pipe'];
  const r =
    process.platform === 'darwin'
      ? spawnSync('script', ['-q', '/dev/null', ...cmd], { stdio, cwd: work })
      : spawnSync('script', ['-qec', cmd.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' '), '/dev/null'], { stdio, cwd: work });
  closeSync(fd);
  rmSync(pwFile);
  if (r.status !== 0) throw new Error(`age failed: ${r.stderr?.toString()} ${r.stdout?.toString()}`);
}

/** Drops the header line, as `tail -n +2` does. */
const body = (bytes: Buffer) => bytes.subarray(bytes.indexOf(10) + 1);
/** The header line is `tessera: ` and a JSON object. */
const headerOf = (bytes: Buffer) => JSON.parse(bytes.subarray(0, bytes.indexOf(10)).toString().replace(/^tessera: /, '')) as { path: string; lock: string };

async function vaultWith(files: Record<string, string>) {
  const fs = new MemoryFS('cli', files);
  const vault = new Vault(fs);
  await vault.load();
  const svc = new EncryptionService(fs, vault, createCryptoCore());
  await svc.discover();
  return { fs, vault, svc };
}

/** Copies the vault's files, dot files included, to the work folder under `prefix`. */
async function exportTo(fs: MemoryFS, prefix: string): Promise<void> {
  const walk = async (dir: string) => {
    for (const e of await fs.list(dir)) {
      if (e.stat.type === 'folder') await walk(e.path);
      else {
        const out = join(work, prefix, e.path);
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(out, await fs.readBinary(e.path));
      }
    }
  };
  await walk('');
}

describe.skipIf(!AGE)('the age command line and Tessera files', { timeout: 120_000 }, () => {
  it('decrypts a note with the password through the key file, and with the recovery key', async () => {
    const { fs, svc } = await vaultWith({ 'Journal/2026-12-09.md': '# Wednesday\n\nInterop text.\n', 'Journal/scan.bin': '\u0000\u0001binary\n' });
    const { lock, recoveryKey } = await svc.createLock('folder', 'Journal', PASSWORD, { hint: '', names: 'visible' });
    await svc.encryptAll(lock);
    await exportTo(fs, 'visible');
    writeFileSync(join(work, 'visible-recovery.txt'), `${recoveryKey}\n`);
    withPassword(PASSWORD, ['-d', '-i', 'visible/Journal/.tessera-key.age', '-o', 'visible-pw.out', 'visible/Journal/2026-12-09.md.age']);
    expect(body(readFileSync(join(work, 'visible-pw.out'))).toString()).toBe('# Wednesday\n\nInterop text.\n');
    const viaRecovery = execFileSync(AGE, ['-d', '-i', 'visible-recovery.txt', 'visible/Journal/scan.bin.age'], { cwd: work });
    expect(body(viaRecovery).toString()).toBe('\u0000\u0001binary\n');
  });

  it('decrypts a hidden-names file, and its first line names the original path', async () => {
    const { fs, svc } = await vaultWith({ 'Trips/Lisbon/Day one.md': 'Tram 28\n' });
    const { lock, recoveryKey } = await svc.createLock('folder', 'Trips', PASSWORD, { hint: '', names: 'hidden' });
    await svc.encryptAll(lock);
    await exportTo(fs, 'hidden');
    writeFileSync(join(work, 'hidden-recovery.txt'), `${recoveryKey}\n`);
    const files = (await fs.list('Trips')).map((e) => e.path).filter((p) => p.endsWith('.age') && !p.split('/').pop()!.startsWith('.'));
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^Trips\/[a-z2-7]{26}\.age$/);
    const plain = execFileSync(AGE, ['-d', '-i', 'hidden-recovery.txt', `hidden/${files[0]}`], { cwd: work });
    expect(headerOf(plain).path).toBe('Lisbon/Day one.md');
    expect(body(plain).toString()).toBe('Tram 28\n');
    withPassword(PASSWORD, ['-d', '-i', 'hidden/Trips/.tessera-key.age', '-o', 'hidden-pw.out', `hidden/${files[0]}`]);
    expect(body(readFileSync(join(work, 'hidden-pw.out'))).toString()).toBe('Tram 28\n');
  });

  it('decrypts a file still under a retired key with the new password, and with the old recovery key', async () => {
    const { fs, svc } = await vaultWith({ 'Old/kept.md': 'written before the change\n' });
    const { lock, recoveryKey } = await svc.createLock('folder', 'Old', PASSWORD, { hint: '', names: 'visible' });
    await svc.encryptAll(lock);
    // New keys are written, the files are not re-encrypted yet: kept.md.age stays under the retired key.
    await svc.beginKeyChange(lock.id, NEW_PASSWORD, PASSWORD);
    await svc.commitKeys(lock.id);
    await exportTo(fs, 'retired');
    writeFileSync(join(work, 'retired-old-recovery.txt'), `${recoveryKey}\n`);
    withPassword(NEW_PASSWORD, ['-d', '-i', 'retired/Old/.tessera-key.age', '-o', 'retired-pw.out', 'retired/Old/kept.md.age']);
    expect(body(readFileSync(join(work, 'retired-pw.out'))).toString()).toBe('written before the change\n');
    const viaOld = execFileSync(AGE, ['-d', '-i', 'retired-old-recovery.txt', 'retired/Old/kept.md.age'], { cwd: work });
    expect(body(viaOld).toString()).toBe('written before the change\n');
  });

  it('opens in Tessera a file that stock age encrypted to the lock’s recipients', async () => {
    const { fs, vault, svc } = await vaultWith({ 'Box/a.md': 'a' });
    const { lock } = await svc.createLock('folder', 'Box', PASSWORD, { hint: '', names: 'visible' });
    await svc.encryptAll(lock);
    const recipients = await svc.crypto.recipients(lock.id);
    const uid = JSON.parse(new TextDecoder().decode((await fs.readBinary('Box/.tessera-lock')).slice())).lock as string;
    const head = encodeHeader({ v: 1, lock: uid, id: 'stockagefileaaaaaaaaaaaaaa', seq: 1, path: 'From age.md' });
    writeFileSync(join(work, 'stock.in'), Buffer.concat([Buffer.from(head), Buffer.from('Written by stock age\n')]));
    execFileSync(AGE, [...recipients.flatMap((r) => ['-r', r]), '-o', 'stock.age', 'stock.in'], { cwd: work });
    await fs.writeBinary('Box/From age.md.age', new Uint8Array(readFileSync(join(work, 'stock.age'))));
    vault.applyExternalChanges([{ type: 'create', path: 'Box/From age.md.age', stat: (await fs.stat('Box/From age.md.age'))! }]);
    expect(new TextDecoder().decode(await svc.readBytes('Box/From age.md.age'))).toBe('Written by stock age\n');
  });
});
