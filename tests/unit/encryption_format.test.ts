import { armor, Decrypter } from 'age-encryption';
import { describe, expect, it } from 'vitest';
import {
  createLock,
  decryptFile,
  encryptFile,
  EncryptionError,
  type FileHeader,
  keyFilePlaintext,
  parseHeaderLine,
  parseKeyFilePlaintext,
  parseLockFile,
  readFileHeader,
  rotateKey,
  serializeLockFile,
  unwrapKey,
  unwrapWithRecovery,
  utf8,
  wrapKey,
} from '@/features/encryption/format';
import { displayName, encryptedPath, isEncrypted, isEncryptedNote, noteLockFiles, plainPath } from '@/features/encryption/paths';

// Tests use a low scrypt cost; one test checks the default.
const FAST = 10;
const dec = new TextDecoder();
const header = (path: string, over: Partial<FileHeader> = {}): FileHeader => ({ v: 1, lock: 'l'.repeat(26), id: 'f'.repeat(26), seq: 1, path, ...over });

/** What `age -d ... | tail -n +2` prints: everything after the first line feed. */
const tailPlus2 = (b: Uint8Array) => b.subarray(b.indexOf(10) + 1);

describe('encryption format', () => {
  it('uses post-quantum hybrid keys for the lock key and the recovery key', async () => {
    const lock = await createLock('pw', { logN: FAST });
    expect(lock.key.identities[0]).toMatch(/^AGE-SECRET-KEY-PQ-1/);
    expect(lock.key.recipient).toMatch(/^age1pq1/);
    expect(lock.recoveryKey).toMatch(/^AGE-SECRET-KEY-PQ-1/);
    expect(lock.key.recoveryRecipient).toMatch(/^age1pq1/);
  });

  it('writes files that a plain age Decrypter opens with the key file or the recovery key alone', async () => {
    const lock = await createLock('correct horse', { hint: 'stable', logN: FAST });
    const ct = await encryptFile(lock.key, header('Secret.md'), utf8('# Secret\n\nThe vault code is 4512.\n'));

    // `age -d -i .tessera-key.age`: the key file is a passphrase-protected identity file.
    const kd = new Decrypter();
    kd.addPassphrase('correct horse');
    const identityFile = await kd.decrypt(armor.decode(lock.keyFile), 'text');
    const d1 = new Decrypter();
    for (const l of identityFile.split('\n')) if (l.startsWith('AGE-SECRET-KEY-')) d1.addIdentity(l);
    const out1 = await d1.decrypt(ct);
    expect(dec.decode(tailPlus2(out1))).toBe('# Secret\n\nThe vault code is 4512.\n');
    expect(parseHeaderLine(out1).header.path).toBe('Secret.md');

    const d2 = new Decrypter();
    d2.addIdentity(lock.recoveryKey);
    expect(dec.decode(tailPlus2(await d2.decrypt(ct)))).toBe('# Secret\n\nThe vault code is 4512.\n');
  });

  it('keeps binary attachments intact after the header is stripped', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 7) % 256);
    const ct = await encryptFile(lock.key, header('scan.pdf'), bytes);
    const d = new Decrypter();
    d.addIdentity(lock.recoveryKey);
    expect(tailPlus2(await d.decrypt(ct))).toEqual(bytes);
    const r = await decryptFile(lock.key.identities, ct);
    expect(r.data).toEqual(bytes);
    expect(r.header.path).toBe('scan.pdf');
  });

  it('reads the header from the first chunk without decrypting the rest', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const ct = await encryptFile(lock.key, header('Big.md', { seq: 9 }), new Uint8Array(1_000_000).fill(65));
    // Damage the last chunk: the header still reads, the full decrypt fails.
    const bad = ct.slice();
    bad[bad.length - 5] ^= 1;
    expect((await readFileHeader(lock.key.identities, bad)).header.seq).toBe(9);
    await expect(decryptFile(lock.key.identities, bad)).rejects.toMatchObject({ kind: 'damaged' });
  });

  it('keeps the plaintext and keys out of everything stored unencrypted', async () => {
    const lock = await createLock('correct horse', { hint: 'the usual', logN: FAST });
    const stored = serializeLockFile(lock.lockFile) + lock.keyFile;
    for (const secret of [...lock.key.identities, lock.recoveryKey, lock.key.recipient, lock.key.recoveryRecipient]) expect(stored).not.toContain(secret);
    expect(parseLockFile(serializeLockFile(lock.lockFile))).toMatchObject({ hint: 'the usual', names: 'visible', version: 1, lock: lock.key.uid });
  });

  it('unwraps with the password and tells a wrong password apart', async () => {
    const lock = await createLock('pw-1', { logN: FAST });
    expect(await unwrapKey(lock.keyFile, 'pw-1')).toEqual(lock.key);
    await expect(unwrapKey(lock.keyFile, 'pw-2')).rejects.toMatchObject({ kind: 'wrong-key' });
  });

  it('reports a damaged key file as damaged', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const bytes = armor.decode(lock.keyFile);
    bytes[bytes.length - 20] ^= 1;
    await expect(unwrapKey(armor.encode(bytes), 'pw')).rejects.toMatchObject({ kind: 'damaged' });
    await expect(unwrapKey('not a key file', 'pw')).rejects.toMatchObject({ kind: 'damaged' });
  });

  it('recovers the lock key from the printed recovery key and checks it is the right one', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const printed = lock.recoveryKey.toLowerCase().replace(/(.{8})/g, '$1 ');
    expect(await unwrapWithRecovery(lock.lockFile, printed)).toEqual(lock.key);
    const other = await createLock('pw', { logN: FAST });
    await expect(unwrapWithRecovery(lock.lockFile, other.recoveryKey)).rejects.toMatchObject({ kind: 'wrong-key' });
    // A wrap swapped in from another lock does not pass for this recovery key.
    await expect(unwrapWithRecovery({ ...lock.lockFile, recoveryWrap: other.lockFile.recoveryWrap }, lock.recoveryKey)).rejects.toBeInstanceOf(EncryptionError);
  });

  it('rewraps for a password change without touching encrypted files', async () => {
    const lock = await createLock('old', { logN: FAST });
    const ct = await encryptFile(lock.key, header('a.md'), utf8('body'));
    const key = await unwrapKey(await wrapKey(lock.key, 'new', FAST), 'new');
    expect(dec.decode((await decryptFile(key.identities, ct)).data)).toBe('body');
  });

  it('rotates to a new generation that still opens files written with retired keys', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const old = await encryptFile(lock.key, header('a.md'), utf8('old save'));
    const { key, recoveryKey } = await rotateKey(lock.key);
    expect(key.generation).toBe(2);
    expect(key.identities.slice(1)).toEqual(lock.key.identities);
    expect(recoveryKey).not.toBe(lock.recoveryKey);
    expect((await decryptFile(key.identities, old)).retired).toBe(true);
    const fresh = await encryptFile(key, header('a.md'), utf8('new save'));
    expect((await decryptFile(key.identities, fresh)).retired).toBe(false);
    // The old lock key and old recovery key no longer open new saves.
    await expect(decryptFile(lock.key.identities, fresh)).rejects.toMatchObject({ kind: 'wrong-key' });
    await expect(decryptFile([lock.recoveryKey], fresh)).rejects.toMatchObject({ kind: 'wrong-key' });
    expect(await parseKeyFilePlaintext(keyFilePlaintext(key))).toEqual(key);
  });

  it('keeps unknown key file lines on rewrite', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const text = keyFilePlaintext(lock.key).replace('# names:', '# future-field: 7\n# names:');
    expect(keyFilePlaintext(await parseKeyFilePlaintext(text))).toContain('# future-field: 7');
  });

  it('fails on any tampered byte and never returns partial plaintext', async () => {
    const lock = await createLock('pw', { logN: FAST });
    const ct = await encryptFile(lock.key, header('a.md'), utf8('x'.repeat(200_000)));
    for (const at of [20, 400, ct.length - 70_000, ct.length - 1]) {
      const bad = ct.slice();
      bad[at] ^= 0x40;
      await expect(decryptFile(lock.key.identities, bad)).rejects.toBeInstanceOf(EncryptionError);
    }
    await expect(decryptFile(lock.key.identities, ct.slice(0, ct.length - 10))).rejects.toMatchObject({ kind: 'damaged' });
    const other = await createLock('pw', { logN: FAST });
    await expect(decryptFile(other.key.identities, ct)).rejects.toMatchObject({ kind: 'wrong-key' });
  });

  it('rejects a missing, oversized or malformed header line', () => {
    expect(() => parseHeaderLine(utf8('hello'))).toThrow(EncryptionError);
    expect(() => parseHeaderLine(utf8('tessera: {"v":1}\n'))).toThrow(EncryptionError);
    expect(() => parseHeaderLine(utf8(`tessera: ${JSON.stringify(header('a'.repeat(3000)))}\n`))).toThrow(EncryptionError);
    expect(() => parseHeaderLine(utf8(`tessera: ${JSON.stringify(header('a.md', { v: 2 }))}\n`))).toThrow(/newer Tessera/);
    expect(() => parseHeaderLine(utf8(`tessera: ${JSON.stringify(header('a.md', { seq: 0 }))}\n`))).toThrow(EncryptionError);
    expect(parseHeaderLine(utf8(`tessera: ${JSON.stringify(header('a.md'))}\nbody`)).header.path).toBe('a.md');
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
      expect(() => parseHeaderLine(utf8(`tessera: ${JSON.stringify(header(path))}\n`)), JSON.stringify(path)).toThrow(EncryptionError);
    }
    for (const ok of ['Plans.md', 'Projects/2026/Plans.md', 'Café.md', 'a b/c-d_e (1).md', 'scan.pdf']) {
      expect(parseHeaderLine(utf8(`tessera: ${JSON.stringify(header(ok))}\nx`)).header.path).toBe(ok);
    }
  });

  it('validates lock file versions and names strictly', async () => {
    const base = { format: 'tessera-lock', lock: 'l'.repeat(26), hint: '', names: 'visible', created: '2026-12-09', recoveryWrap: 'x' };
    for (const version of [0, -1, 1.5, '1', null]) expect(() => parseLockFile(JSON.stringify({ ...base, version }))).toThrow(EncryptionError);
    expect(() => parseLockFile(JSON.stringify({ ...base, version: 1, names: 'secret' }))).toThrow(EncryptionError);
    // A higher advisory version still parses; the key file's version governs.
    expect(parseLockFile(JSON.stringify({ ...base, version: 7 })).version).toBe(7);
    await expect(parseKeyFilePlaintext('# tessera-lock-key 2\nAGE-SECRET-KEY-PQ-1X\n')).rejects.toMatchObject({ kind: 'unsupported' });
    await expect(parseKeyFilePlaintext(`# tessera-lock-key 1\n# lock: ${'l'.repeat(26)}\n# generation: 1\n# names: odd\n# recovery: age1pq1x\nAGE-SECRET-KEY-PQ-1X\n`)).rejects.toMatchObject({ kind: 'damaged' });
  });

  it('keeps unknown lock file fields on rewrite', () => {
    const parsed = parseLockFile(JSON.stringify({ format: 'tessera-lock', version: 1, lock: 'l'.repeat(26), hint: '', names: 'visible', created: '2026-12-09', recoveryWrap: 'x', future: { a: 1 } }));
    expect(JSON.parse(serializeLockFile(parsed)).future).toEqual({ a: 1 });
  });

  it('uses scrypt logN 18 by default', async () => {
    // The scrypt stanza of the key file's age header names the work factor in clear.
    const keyFileWorkFactor = (keyFile: string) => Number(/^-> scrypt \S+ (\d+)$/m.exec(new TextDecoder().decode(armor.decode(keyFile).subarray(0, 200)))?.[1]);
    const lock = await createLock('pw');
    expect(keyFileWorkFactor(lock.keyFile)).toBe(18);
  });

  it('names encrypted files by appending .age and recognizes sync conflict copies', () => {
    expect(encryptedPath('Ideas/Plans.md')).toBe('Ideas/Plans.md.age');
    expect(plainPath('Ideas/Plans.md.age')).toBe('Ideas/Plans.md');
    expect(isEncryptedNote('Ideas/Plans.md.age')).toBe(true);
    expect(isEncryptedNote('Ideas/Plans.md.sync-conflict-20261209-101500-ABCDEFG.age')).toBe(true);
    expect(isEncryptedNote('scan.pdf.age')).toBe(false);
    expect(isEncrypted('scan.pdf.age')).toBe(true);
    expect(isEncrypted('Ideas/.tessera-key.age')).toBe(false);
    expect(isEncrypted('Ideas/.Plans.md.age.tessera-key.age')).toBe(false);
    expect(displayName('Ideas/Plans.md.age')).toBe('Plans');
    expect(noteLockFiles('Ideas/Plans.md.age')).toEqual({ lock: 'Ideas/.Plans.md.age.tessera-lock', key: 'Ideas/.Plans.md.age.tessera-key.age' });
  });
});
