import { armor, Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from 'age-encryption';
import { damaged, EncryptionError, type FileHeader, FORMAT_VERSION, HEADER_PREFIX, HEADER_VERSION, isSafeLockPath, KEY_FILE_MAGIC, type LockFile, type LockKey, MAX_HEADER_BYTES, type NamesMode, parseNames, randomId, SCRYPT_LOG_N } from './lockFormat';

export * from './lockFormat';

/**
 * Tessera's encryption format, version 1 (docs/ENCRYPTION_FORMAT.md). Every file is an age v1 file
 * encrypted to two hybrid post-quantum recipients, the lock key and the recovery key; its plaintext
 * starts with one `tessera:` header line. Nothing here implements a primitive: all cryptography
 * goes through `age-encryption`.
 */

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

function classify(err: unknown): EncryptionError {
  if (err instanceof EncryptionError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/no identity matched/i.test(msg)) return new EncryptionError('wrong-key', msg);
  if (/work factor is too high/i.test(msg)) return new EncryptionError('unsupported', msg);
  return new EncryptionError('damaged', msg);
}

export function keyFilePlaintext(k: LockKey): string {
  return [`${KEY_FILE_MAGIC} ${FORMAT_VERSION}`, `# lock: ${k.uid}`, `# generation: ${k.generation}`, ...k.extra, `# names: ${k.names}`, `# recovery: ${k.recoveryRecipient}`, ...k.identities].join('\n') + '\n';
}

export async function parseKeyFilePlaintext(text: string): Promise<LockKey> {
  const lines = text.split(/\r?\n/).filter((l) => l !== '');
  const magic = lines[0]?.startsWith(KEY_FILE_MAGIC + ' ') ? Number(lines[0].slice(KEY_FILE_MAGIC.length + 1)) : NaN;
  if (!Number.isInteger(magic) || magic < 1) throw damaged('The key file is not a Tessera lock key.');
  if (magic > FORMAT_VERSION) throw new EncryptionError('unsupported', `This lock uses key format ${magic}. Update to a newer Tessera to open it.`);
  const known = new Map<string, string>();
  const extra: string[] = [];
  const identities: string[] = [];
  for (const line of lines.slice(1)) {
    const m = /^# ([a-z-]+): (.*)$/.exec(line);
    if (m && ['lock', 'generation', 'names', 'recovery'].includes(m[1])) known.set(m[1], m[2].trim());
    else if (line.startsWith('AGE-SECRET-KEY-')) identities.push(line.trim());
    else extra.push(line);
  }
  const uid = known.get('lock') ?? '';
  const generation = Number(known.get('generation'));
  const recoveryRecipient = known.get('recovery') ?? '';
  if (!/^[a-z2-7]{26}$/.test(uid) || !Number.isInteger(generation) || generation < 1 || !recoveryRecipient.startsWith('age1') || !identities.length) throw damaged('The key file is incomplete.');
  const names = parseNames(known.get('names'));
  let recipient: string;
  try {
    recipient = await identityToRecipient(identities[0]);
  } catch {
    throw damaged('The key file holds an invalid key.');
  }
  return { uid, generation, names, identities, recipient, recoveryRecipient, extra };
}

export interface NewLock {
  lockFile: LockFile;
  /** Armored age file for `.tessera-key.age`. */
  keyFile: string;
  key: LockKey;
  /** The printable recovery key, an `AGE-SECRET-KEY-PQ-1...` identity. Never stored by Tessera. */
  recoveryKey: string;
}

/** Wraps lock keys with a password (scrypt). One scrypt; about 400 ms at logN 18. */
export async function wrapKey(key: LockKey, password: string, logN = SCRYPT_LOG_N): Promise<string> {
  const e = new Encrypter();
  e.setPassphrase(password);
  e.setScryptWorkFactor(logN);
  return armor.encode(await e.encrypt(keyFilePlaintext(key)));
}

/** The key file text encrypted to the recovery key, for `recoveryWrap`. */
export async function wrapForRecovery(key: LockKey): Promise<string> {
  const e = new Encrypter();
  e.addRecipient(key.recoveryRecipient);
  return armor.encode(await e.encrypt(keyFilePlaintext(key)));
}

export async function unwrapKey(keyFile: string, password: string): Promise<LockKey> {
  let bytes: Uint8Array;
  try {
    bytes = armor.decode(keyFile);
  } catch (err) {
    throw damaged(`The key file is damaged: ${(err as Error).message}`);
  }
  const d = new Decrypter();
  d.addPassphrase(password);
  let text: string;
  try {
    text = await d.decrypt(bytes, 'text');
  } catch (err) {
    throw classify(err);
  }
  return parseKeyFilePlaintext(text);
}

/** Recovers the lock keys from `recoveryWrap` with the printed recovery key. */
export async function unwrapWithRecovery(lock: LockFile, recoveryKey: string): Promise<LockKey> {
  const id = normalizeRecoveryKey(recoveryKey);
  let key: LockKey;
  try {
    const d = new Decrypter();
    d.addIdentity(id);
    key = await parseKeyFilePlaintext(await d.decrypt(armor.decode(lock.recoveryWrap), 'text'));
  } catch (err) {
    throw classify(err);
  }
  // The wrap is unauthenticated input: it must name the key that was entered.
  if (key.recoveryRecipient !== (await identityToRecipient(id))) throw damaged('The recovery data does not belong to this recovery key.');
  return key;
}

/** Accepts the printed key with spaces, line breaks or lowercase letters. */
export function normalizeRecoveryKey(input: string): string {
  return input.replace(/\s+/g, '').toUpperCase();
}

export async function createLock(password: string, opts: { hint?: string; names?: NamesMode; now?: Date; logN?: number } = {}): Promise<NewLock> {
  const identity = await generateHybridIdentity();
  const recoveryKey = await generateHybridIdentity();
  const names = opts.names ?? 'visible';
  const key: LockKey = { uid: randomId(), generation: 1, names, identities: [identity], recipient: await identityToRecipient(identity), recoveryRecipient: await identityToRecipient(recoveryKey), extra: [] };
  const keyFile = await wrapKey(key, password, opts.logN);
  const lockFile: LockFile = { format: 'tessera-lock', version: FORMAT_VERSION, lock: key.uid, hint: opts.hint ?? '', names, created: (opts.now ?? new Date()).toISOString().slice(0, 10), recoveryWrap: await wrapForRecovery(key) };
  return { lockFile, keyFile, key, recoveryKey };
}

/** A new generation: fresh lock and recovery keys, the old lock keys kept as retired. */
export async function rotateKey(key: LockKey): Promise<{ key: LockKey; recoveryKey: string }> {
  const identity = await generateHybridIdentity();
  const recoveryKey = await generateHybridIdentity();
  return {
    key: { ...key, generation: key.generation + 1, identities: [identity, ...key.identities], recipient: await identityToRecipient(identity), recoveryRecipient: await identityToRecipient(recoveryKey) },
    recoveryKey,
  };
}

export function encodeHeader(h: FileHeader): Uint8Array {
  const line = enc.encode(HEADER_PREFIX + JSON.stringify({ v: h.v, lock: h.lock, id: h.id, seq: h.seq, path: h.path.normalize('NFC') }) + '\n');
  if (line.length > MAX_HEADER_BYTES) throw new Error('The file path is too long to encrypt.');
  return line;
}

/** Splits a decrypted payload into its validated header and the original bytes. */
export function parseHeaderLine(plain: Uint8Array): { header: FileHeader; data: Uint8Array } {
  const nl = plain.subarray(0, MAX_HEADER_BYTES).indexOf(10);
  if (nl < 0) throw damaged('The file has no Tessera header.');
  let line: string;
  try {
    line = dec.decode(plain.subarray(0, nl));
  } catch {
    throw damaged('The file header is not text.');
  }
  if (!line.startsWith(HEADER_PREFIX)) throw damaged('The file has no Tessera header.');
  let o: Partial<FileHeader>;
  try {
    o = JSON.parse(line.slice(HEADER_PREFIX.length));
  } catch {
    throw damaged('The file header is malformed.');
  }
  if (!o || typeof o !== 'object' || typeof o.v !== 'number') throw damaged('The file header is malformed.');
  if (o.v > HEADER_VERSION) throw new EncryptionError('unsupported', 'This file was written by a newer Tessera.');
  if (o.v !== HEADER_VERSION || typeof o.lock !== 'string' || typeof o.id !== 'string' || !/^[a-z2-7]{26}$/.test(o.id) || typeof o.seq !== 'number' || !Number.isInteger(o.seq) || o.seq < 1) throw damaged('The file header is malformed.');
  if (typeof o.path !== 'string' || !isSafeLockPath(o.path)) throw damaged('The file header names an invalid path.');
  return { header: { v: o.v, lock: o.lock, id: o.id, seq: o.seq, path: o.path }, data: plain.subarray(nl + 1) };
}

/** Encrypts to the current lock key and the recovery key. */
export async function encryptFile(key: LockKey, header: FileHeader, data: Uint8Array): Promise<Uint8Array> {
  return encryptToRecipients([key.recipient, key.recoveryRecipient], header, data);
}

/** Encryption needs only the public recipients, so it can run where no secret key is held. */
export async function encryptToRecipients(recipients: string[], header: FileHeader, data: Uint8Array): Promise<Uint8Array> {
  const head = encodeHeader(header);
  const payload = new Uint8Array(head.length + data.length);
  payload.set(head);
  payload.set(data, head.length);
  const e = new Encrypter();
  for (const r of recipients) e.addRecipient(r);
  return e.encrypt(payload);
}

async function withIdentities<T>(identities: string[], run: (d: Decrypter) => Promise<T>): Promise<{ value: T; retired: boolean }> {
  // The current key first, alone, so a file written with a retired key is recognized as such.
  let last: EncryptionError | null = null;
  for (let i = 0; i < identities.length; i++) {
    const d = new Decrypter();
    try {
      d.addIdentity(identities[i]);
      return { value: await run(d), retired: i > 0 };
    } catch (err) {
      last = classify(err);
      if (last.kind !== 'wrong-key') throw last;
    }
  }
  throw last ?? new EncryptionError('wrong-key', 'No key given.');
}

/** Decrypts and validates the header. Never returns partial plaintext. */
export async function decryptFile(identities: string[], data: Uint8Array): Promise<{ header: FileHeader; data: Uint8Array; retired: boolean }> {
  const { value, retired } = await withIdentities(identities, (d) => d.decrypt(data));
  return { ...parseHeaderLine(value), retired };
}

/** Reads only the header, by decrypting the first 64 KiB chunk. */
export async function readFileHeader(identities: string[], data: Uint8Array): Promise<{ header: FileHeader; retired: boolean }> {
  const { value, retired } = await withIdentities(identities, async (d) => {
    const stream = await d.decrypt(new Blob([data as BlobPart]).stream());
    const reader = stream.getReader();
    try {
      const first = await reader.read();
      return first.value ?? new Uint8Array();
    } finally {
      void reader.cancel().catch(() => {});
    }
  });
  return { header: parseHeaderLine(value).header, retired };
}

export function utf8(text: string): Uint8Array {
  return enc.encode(text);
}

/** Strict UTF-8 decode: a note that is not valid UTF-8 is reported as damaged. */
export function fromUtf8(data: Uint8Array): string {
  try {
    return dec.decode(data);
  } catch {
    throw damaged('The decrypted note is not valid UTF-8 text.');
  }
}

/** scrypt work factor written in a key file's header, read without decrypting. */
export function keyFileWorkFactor(keyFile: string): number | null {
  try {
    const head = new TextDecoder().decode(armor.decode(keyFile).subarray(0, 200));
    const m = /^-> scrypt \S+ (\d+)$/m.exec(head);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

