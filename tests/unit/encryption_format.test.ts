import { armor, Decrypter } from 'age-encryption';
import { describe, expect, it } from 'vitest';
import {
  createLock,
  decryptFile,
  encryptFile,
  EncryptionError,
  fromUtf8,
  keyFileWorkFactor,
  parseKeyFilePlaintext,
  parseLockFile,
  serializeLockFile,
  splitPathHeader,
  unwrapKey,
  unwrapWithRecovery,
  utf8,
  wrapKey,
} from '@/features/encryption/format';
import { displayName, encryptedPath, isEncrypted, isEncryptedNote, noteLockFiles, plainPath } from '@/features/encryption/paths';

// Tests use a low scrypt cost; one test checks the default.
const FAST = 10;

describe('encryption format', () => {
  it('writes files that a plain age Decrypter opens with the key file or the recovery key alone', async () => {
    const lock = await createLock('correct horse', { hint: 'stable', logN: FAST });
    const note = utf8('# Secret\n\nThe vault code is 4512.\n');
    const ct = await encryptFile(lock.key, note);

    // The key file is a passphrase-protected identity file: decrypt it, then use it as `-i`.
    const kd = new Decrypter();
    kd.addPassphrase('correct horse');
    const identityFile = await kd.decrypt(armor.decode(lock.keyFile), 'text');
    const identity = identityFile.split('\n').find((l) => l.startsWith('AGE-SECRET-KEY-1'))!;
    const d1 = new Decrypter();
    d1.addIdentity(identity);
    expect(await d1.decrypt(ct, 'text')).toBe('# Secret\n\nThe vault code is 4512.\n');

    const d2 = new Decrypter();
    d2.addIdentity(lock.recoveryKey);
    expect(await d2.decrypt(ct, 'text')).toBe('# Secret\n\nThe vault code is 4512.\n');
  });

  it('keeps the plaintext and key out of everything stored unencrypted', async () => {
    const lock = await createLock('correct horse', { hint: 'the usual', logN: FAST });
    const stored = serializeLockFile(lock.lockFile) + lock.keyFile;
    expect(stored).not.toContain(lock.key.identity);
    expect(stored).not.toContain(lock.recoveryKey);
    expect(stored).not.toContain(lock.key.recipient);
    expect(stored).not.toContain(lock.key.recoveryRecipient);
    expect(parseLockFile(serializeLockFile(lock.lockFile))).toMatchObject({ hint: 'the usual', names: 'visible', version: 1 });
  });

  it('unwraps with the password and tells a wrong password apart', async () => {
    const lock = await createLock('pw-1', { logN: FAST });
    const key = await unwrapKey(lock.keyFile, 'pw-1');
    expect(key).toEqual(lock.key);
    await expect(unwrapKey(lock.keyFile, 'pw-2')).rejects.toMatchObject({ kind: 'wrong-key' });
  });

  it('reports a damaged key file as damaged', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const bytes = armor.decode(lock.keyFile);
    bytes[bytes.length - 2] ^= 1;
    await expect(unwrapKey(armor.encode(bytes), 'pw')).rejects.toMatchObject({ kind: 'damaged' });
    await expect(unwrapKey('not a key file', 'pw')).rejects.toMatchObject({ kind: 'damaged' });
  });

  it('recovers the lock key from the printed recovery key, spaces and case ignored', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const printed = lock.recoveryKey.toLowerCase().replace(/(.{8})/g, '$1 ');
    expect(await unwrapWithRecovery(lock.lockFile, printed)).toEqual(lock.key);
    const other = await createLock('pw', { logN: FAST });
    await expect(unwrapWithRecovery(lock.lockFile, other.recoveryKey)).rejects.toMatchObject({ kind: 'wrong-key' });
  });

  it('rewraps for a password change without touching encrypted files', async () => {
    const lock = await createLock('old', { logN: FAST });
    const ct = await encryptFile(lock.key, utf8('body'));
    const next = await wrapKey(lock.key, 'new', FAST);
    const key = await unwrapKey(next, 'new');
    expect(fromUtf8(await decryptFile(key.identity, ct))).toBe('body');
    await expect(unwrapKey(next, 'old')).rejects.toBeInstanceOf(EncryptionError);
  });

  it('fails on any tampered byte and never returns partial plaintext', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const body = utf8('x'.repeat(200_000));
    const ct = await encryptFile(lock.key, body);
    for (const at of [20, 120, ct.length - 70_000, ct.length - 1]) {
      const bad = ct.slice();
      bad[at] ^= 0x40;
      await expect(decryptFile(lock.key.identity, bad)).rejects.toBeInstanceOf(EncryptionError);
    }
    await expect(decryptFile(lock.key.identity, ct.slice(0, ct.length - 10))).rejects.toMatchObject({ kind: 'damaged' });
    const other = await createLock('pw', { logN: FAST });
    await expect(decryptFile(other.key.identity, ct)).rejects.toMatchObject({ kind: 'wrong-key' });
  });

  it('carries the path in a first line under hidden names', async () => {
    const lock = await createLock('pw', { logN: FAST, names: 'hidden' });
    const ct = await encryptFile(lock.key, utf8('hello'), 'Projects/Plans.md');
    const plain = await decryptFile(lock.key.identity, ct);
    expect(fromUtf8(plain)).toBe('tessera-path: "Projects/Plans.md"\nhello');
    const { path, data } = splitPathHeader(plain);
    expect(path).toBe('Projects/Plans.md');
    expect(fromUtf8(data)).toBe('hello');
    expect(() => splitPathHeader(utf8('tessera-path: "../x"\n'))).toThrow(EncryptionError);
    expect(() => splitPathHeader(utf8('hello'))).toThrow(EncryptionError);
  });

  it('rejects every hostile path header, since a planted ciphertext controls it', () => {
    const hostile = [
      '../outside.md', 'a/../../outside.md', '/etc/passwd', 'a//b.md', './a.md', 'a/./b.md', 'a/', '',
      'a\\b.md', '..\\x.md', 'C:/x.md', 'C:x.md', '\\\\server\\share\\x.md', '//server/share/x.md',
      'a\u0000b.md', 'a\nb.md', 'a\u007fb.md', 'a\u202eb.md', 'note. ', 'note.md.', 'dir./x.md', ' dir/x.md',
      'CON', 'con.md', 'Dir/NUL.txt', 'COM1.md', 'lpt9', 'AUX.md.age',
      'a\u2215b.md', 'a\uff0fb.md', '\u2024\u2024/x.md', '\uff0e\uff0e/x.md', 'Cafe\u0301.md',
      '.tessera-lock', 'a/.tessera-key.age', '.hidden.md', 'x.md.partial',
    ];
    for (const path of hostile) {
      expect(() => splitPathHeader(utf8(`tessera-path: ${JSON.stringify(path)}\n`)), JSON.stringify(path)).toThrow(EncryptionError);
    }
    for (const ok of ['Plans.md', 'Projects/2026/Plans.md', 'Café.md', 'a b/c-d_e (1).md', 'scan.pdf']) {
      expect(splitPathHeader(utf8(`tessera-path: ${JSON.stringify(ok)}\nx`)).path).toBe(ok);
    }
  });

  it('refuses a lock written by a newer format', async () => {
    expect(() => parseLockFile(JSON.stringify({ format: 'tessera-lock', version: 2 }))).toThrow(/Update Tessera/);
    await expect(parseKeyFilePlaintext('# tessera-lock-key 2\nAGE-SECRET-KEY-1X\n')).rejects.toMatchObject({ kind: 'unsupported' });
  });

  it('keeps unknown lock file fields on rewrite', () => {
    const parsed = parseLockFile(JSON.stringify({ format: 'tessera-lock', version: 1, hint: '', names: 'visible', created: '2026-12-09', recoveryWrap: 'x', future: { a: 1 } }));
    expect(JSON.parse(serializeLockFile(parsed)).future).toEqual({ a: 1 });
  });

  it('uses scrypt logN 18 by default', async () => {
    const lock = await createLock('pw');
    expect(keyFileWorkFactor(lock.keyFile)).toBe(18);
  });

  it('names encrypted files by appending .age', () => {
    expect(encryptedPath('Ideas/Plans.md')).toBe('Ideas/Plans.md.age');
    expect(plainPath('Ideas/Plans.md.age')).toBe('Ideas/Plans.md');
    expect(isEncryptedNote('Ideas/Plans.md.age')).toBe(true);
    expect(isEncryptedNote('scan.pdf.age')).toBe(false);
    expect(isEncrypted('scan.pdf.age')).toBe(true);
    expect(displayName('Ideas/Plans.md.age')).toBe('Plans');
    expect(noteLockFiles('Ideas/Plans.md.age')).toEqual({ lock: 'Ideas/.Plans.md.age.tessera-lock', key: 'Ideas/.Plans.md.age.tessera-key.age' });
  });
});
