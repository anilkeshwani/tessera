import { armor, Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from 'age-encryption';
import { normalizePath } from '@/core/path';

/**
 * Tessera's encryption format, version 1 (docs/ENCRYPTION_FORMAT.md). Every file is an age v1 file
 * encrypted to two hybrid post-quantum recipients, the lock key and the recovery key; its plaintext
 * starts with one `tessera:` header line. Nothing here implements a primitive: all cryptography
 * goes through `age-encryption`.
 */

export const FORMAT_VERSION = 1;
export const HEADER_VERSION = 1;
export const SCRYPT_LOG_N = 18;
export const LOCK_FILE = '.tessera-lock';
export const KEY_FILE = '.tessera-key.age';
export const ENCRYPTED_EXT = 'age';
export const MAX_HEADER_BYTES = 2048;
const KEY_FILE_MAGIC = '# tessera-lock-key';
const HEADER_PREFIX = 'tessera: ';

export type NamesMode = 'visible' | 'hidden';

/** The plaintext, unauthenticated `.tessera-lock` file. Unknown fields survive a rewrite. */
export interface LockFile {
  format: 'tessera-lock';
  version: number;
  lock: string;
  hint: string;
  names: NamesMode;
  created: string;
  recoveryWrap: string;
  [extra: string]: unknown;
}

/** What the password-protected key file authenticates. */
export interface LockKey {
  uid: string;
  generation: number;
  names: NamesMode;
  /** Current lock key first, then retired keys, newest first. */
  identities: string[];
  /** Recipient of the current lock key. */
  recipient: string;
  recoveryRecipient: string;
  /** Key file lines this version does not know, kept on rewrite. */
  extra: string[];
}

/** The first line of every encrypted file's plaintext. */
export interface FileHeader {
  v: number;
  lock: string;
  id: string;
  seq: number;
  path: string;
}

export type DecryptFailure = 'wrong-key' | 'damaged';

/** An age operation failed. `kind` separates "this key does not open it" from a corrupt file. */
export class EncryptionError extends Error {
  constructor(
    readonly kind: DecryptFailure | 'unsupported',
    message: string,
  ) {
    super(message);
    this.name = 'EncryptionError';
  }
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

function classify(err: unknown): EncryptionError {
  if (err instanceof EncryptionError) return err;
  const msg = err instanceof Error ? err.message : String(err);
  if (/no identity matched/i.test(msg)) return new EncryptionError('wrong-key', msg);
  if (/work factor is too high/i.test(msg)) return new EncryptionError('unsupported', msg);
  return new EncryptionError('damaged', msg);
}

const damaged = (msg: string) => new EncryptionError('damaged', msg);

function parseNames(v: unknown): NamesMode {
  if (v === 'visible' || v === 'hidden') return v;
  throw damaged('The lock names an unknown file name mode.');
}

/** 26 random base32 characters: lock uids, file ids and hidden-name file names. */
export function randomId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = '';
  for (const b of crypto.getRandomValues(new Uint8Array(26))) out += alphabet[b & 31];
  return out;
}

export function parseLockFile(text: string): LockFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw damaged('The lock file is not valid JSON.');
  }
  const o = raw as Partial<LockFile>;
  if (!o || typeof o !== 'object' || o.format !== 'tessera-lock') throw damaged('The lock file is not a Tessera lock.');
  // Advisory only: anyone can edit this file, so a higher version warns but never blocks.
  if (typeof o.version !== 'number' || !Number.isInteger(o.version) || o.version < 1) throw damaged('The lock file has an invalid version.');
  if (typeof o.lock !== 'string' || !/^[a-z2-7]{26}$/.test(o.lock)) throw damaged('The lock file has no valid lock id.');
  return { ...o, hint: typeof o.hint === 'string' ? o.hint : '', names: parseNames(o.names), created: String(o.created ?? ''), recoveryWrap: String(o.recoveryWrap ?? '') } as LockFile;
}

export function serializeLockFile(lock: LockFile): string {
  return JSON.stringify(lock, null, 2) + '\n';
}

/** The key file's plaintext: a valid age identity file whose comments carry the authenticated settings. */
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
  const head = encodeHeader(header);
  const payload = new Uint8Array(head.length + data.length);
  payload.set(head);
  payload.set(data, head.length);
  const e = new Encrypter();
  e.addRecipient(key.recipient);
  e.addRecipient(key.recoveryRecipient);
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

const UNSAFE_CHARS = /[\\:\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩﻿⁄∕∖⧸⧹﹨]/;
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/**
 * True for a path that may name a file inside a lock folder: relative, already normalized, no
 * hidden, reserved or Windows-unsafe segment, and no character that compatibility normalization
 * turns into a separator or a dot segment. A header path is attacker-controlled input.
 */
export function isSafeLockPath(path: string): boolean {
  if (!path || path.length > 1024 || normalizePath(path) !== path || UNSAFE_CHARS.test(path)) return false;
  for (const seg of path.split('/')) {
    const compat = seg.normalize('NFKC');
    if (/[/\\:]/.test(compat) || compat === '.' || compat === '..') return false;
    if (seg.startsWith('.') || compat.startsWith('.') || /[. ]$/.test(seg) || /[. ]$/.test(compat) || seg.startsWith(' ')) return false;
    if (RESERVED.test(seg.split('.')[0]) || seg.endsWith('.partial')) return false;
  }
  return true;
}
