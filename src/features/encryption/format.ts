import { armor, Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';
import { normalizePath } from '@/core/path';

/**
 * Tessera's encryption format, version 1. See docs/ENCRYPTION_FORMAT.md: every file is an age v1
 * file with two X25519 recipients (lock key and recovery key); the lock key sits in a scrypt key file.
 * Nothing here implements a primitive: all cryptography goes through `age-encryption`.
 */

export const FORMAT_VERSION = 1;
export const SCRYPT_LOG_N = 18;
export const LOCK_FILE = '.tessera-lock';
export const KEY_FILE = '.tessera-key.age';
export const ENCRYPTED_EXT = 'age';
const KEY_FILE_MAGIC = '# tessera-lock-key';
const PATH_PREFIX = 'tessera-path: ';

export type NamesMode = 'visible' | 'hidden';

/** The plaintext, unauthenticated `.tessera-lock` file. Unknown fields survive a rewrite. */
export interface LockFile {
  format: 'tessera-lock';
  version: number;
  hint: string;
  names: NamesMode;
  created: string;
  recoveryWrap: string;
  [extra: string]: unknown;
}

/** What the password-protected key file authenticates. */
export interface LockKey {
  identity: string;
  recipient: string;
  recoveryRecipient: string;
  names: NamesMode;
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

export function parseLockFile(text: string): LockFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new EncryptionError('damaged', 'The lock file is not valid JSON.');
  }
  const o = raw as Partial<LockFile>;
  if (!o || typeof o !== 'object' || o.format !== 'tessera-lock' || typeof o.version !== 'number') throw new EncryptionError('damaged', 'The lock file is not a Tessera lock.');
  if (o.version > FORMAT_VERSION) throw new EncryptionError('unsupported', `This lock uses format ${o.version}. Update Tessera to open it.`);
  return { ...o, hint: typeof o.hint === 'string' ? o.hint : '', names: o.names === 'hidden' ? 'hidden' : 'visible', created: String(o.created ?? ''), recoveryWrap: String(o.recoveryWrap ?? '') } as LockFile;
}

export function serializeLockFile(lock: LockFile): string {
  return JSON.stringify(lock, null, 2) + '\n';
}

/** The key file's plaintext: a valid age identity file whose comments carry the authenticated settings. */
export function keyFilePlaintext(k: Omit<LockKey, 'recipient'>): string {
  return `${KEY_FILE_MAGIC} ${FORMAT_VERSION}\n# recovery: ${k.recoveryRecipient}\n# names: ${k.names}\n${k.identity}\n`;
}

export async function parseKeyFilePlaintext(text: string): Promise<LockKey> {
  const lines = text.split(/\r?\n/);
  const magic = lines[0]?.startsWith(KEY_FILE_MAGIC + ' ') ? Number(lines[0].slice(KEY_FILE_MAGIC.length + 1)) : NaN;
  if (!Number.isInteger(magic)) throw new EncryptionError('damaged', 'The key file is not a Tessera lock key.');
  if (magic > FORMAT_VERSION) throw new EncryptionError('unsupported', `This lock uses format ${magic}. Update Tessera to open it.`);
  const field = (name: string) => lines.find((l) => l.startsWith(`# ${name}: `))?.slice(name.length + 4).trim();
  const identity = lines.find((l) => l.startsWith('AGE-SECRET-KEY-1'))?.trim();
  const recoveryRecipient = field('recovery');
  if (!identity || !recoveryRecipient?.startsWith('age1')) throw new EncryptionError('damaged', 'The key file is incomplete.');
  return { identity, recipient: await identityToRecipient(identity), recoveryRecipient, names: field('names') === 'hidden' ? 'hidden' : 'visible' };
}

export interface NewLock {
  lockFile: LockFile;
  /** Armored age file for `.tessera-key.age`. */
  keyFile: string;
  key: LockKey;
  /** The printable recovery key, an `AGE-SECRET-KEY-1...` identity. Never stored by Tessera. */
  recoveryKey: string;
}

/** Wraps a lock key with a password (scrypt). One scrypt; about 400 ms at logN 18. */
export async function wrapKey(key: Omit<LockKey, 'recipient'>, password: string, logN = SCRYPT_LOG_N): Promise<string> {
  const e = new Encrypter();
  e.setPassphrase(password);
  e.setScryptWorkFactor(logN);
  return armor.encode(await e.encrypt(keyFilePlaintext(key)));
}

export async function unwrapKey(keyFile: string, password: string): Promise<LockKey> {
  let bytes: Uint8Array;
  try {
    bytes = armor.decode(keyFile);
  } catch (err) {
    throw new EncryptionError('damaged', `The key file is damaged: ${(err as Error).message}`);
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

/** Recovers the lock key from `recoveryWrap` with the printed recovery key. */
export async function unwrapWithRecovery(lock: LockFile, recoveryKey: string): Promise<LockKey> {
  const id = normalizeRecoveryKey(recoveryKey);
  const d = new Decrypter();
  try {
    d.addIdentity(id);
    return await parseKeyFilePlaintext(await d.decrypt(armor.decode(lock.recoveryWrap), 'text'));
  } catch (err) {
    throw classify(err);
  }
}

/** Accepts the printed key with spaces, line breaks or lowercase letters. */
export function normalizeRecoveryKey(input: string): string {
  return input.replace(/\s+/g, '').toUpperCase();
}

export async function createLock(password: string, opts: { hint?: string; names?: NamesMode; now?: Date; logN?: number } = {}): Promise<NewLock> {
  const identity = await generateX25519Identity();
  const recoveryKey = await generateX25519Identity();
  const names = opts.names ?? 'visible';
  const key: LockKey = { identity, recipient: await identityToRecipient(identity), recoveryRecipient: await identityToRecipient(recoveryKey), names };
  const keyFile = await wrapKey(key, password, opts.logN);
  const rw = new Encrypter();
  rw.addRecipient(key.recoveryRecipient);
  const recoveryWrap = armor.encode(await rw.encrypt(keyFilePlaintext(key)));
  const lockFile: LockFile = { format: 'tessera-lock', version: FORMAT_VERSION, hint: opts.hint ?? '', names, created: (opts.now ?? new Date()).toISOString().slice(0, 10), recoveryWrap };
  return { lockFile, keyFile, key, recoveryKey };
}

/** Encrypts to the lock key and the recovery key. Hidden names put the path in a first line. */
export async function encryptFile(key: LockKey, data: Uint8Array, hiddenPath?: string): Promise<Uint8Array> {
  const e = new Encrypter();
  e.addRecipient(key.recipient);
  e.addRecipient(key.recoveryRecipient);
  return e.encrypt(hiddenPath === undefined ? data : withPathHeader(hiddenPath, data));
}

export async function decryptFile(identity: string, data: Uint8Array): Promise<Uint8Array> {
  const d = new Decrypter();
  d.addIdentity(identity);
  try {
    return await d.decrypt(data);
  } catch (err) {
    throw classify(err);
  }
}

export function withPathHeader(path: string, data: Uint8Array): Uint8Array {
  const head = enc.encode(PATH_PREFIX + JSON.stringify(path) + '\n');
  const out = new Uint8Array(head.length + data.length);
  out.set(head);
  out.set(data, head.length);
  return out;
}

/** Splits a hidden-names payload into its path and the original bytes. */
export function splitPathHeader(data: Uint8Array): { path: string; data: Uint8Array } {
  const nl = data.indexOf(10);
  const line = nl < 0 ? '' : dec.decode(data.subarray(0, nl));
  if (!line.startsWith(PATH_PREFIX)) throw new EncryptionError('damaged', 'The file has no name header.');
  let path: unknown;
  try {
    path = JSON.parse(line.slice(PATH_PREFIX.length));
  } catch {
    path = null;
  }
  if (typeof path !== 'string' || !isSafeLockPath(path)) throw new EncryptionError('damaged', 'The file has an invalid name header.');
  return { path, data: data.subarray(nl + 1) };
}

const UNSAFE_CHARS = /[\\:\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\u2044\u2215\u2216\u29f8\u29f9\ufe68]/;
const RESERVED = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;

/**
 * True for a path that may name a file inside a lock folder: relative, already normalized, no
 * hidden, reserved or Windows-unsafe segment, and no character that compatibility normalization
 * turns into a separator or a dot segment. A hidden-names header is attacker-controlled input.
 */
export function isSafeLockPath(path: string): boolean {
  if (!path || path.length > 1024 || normalizePath(path) !== path || UNSAFE_CHARS.test(path)) return false;
  for (const seg of path.split('/')) {
    const compat = seg.normalize('NFKC');
    if (/[\/\\:]/.test(compat) || compat === '.' || compat === '..') return false;
    if (seg.startsWith('.') || compat.startsWith('.') || /[. ]$/.test(seg) || /[. ]$/.test(compat) || seg.startsWith(' ')) return false;
    if (RESERVED.test(seg.split('.')[0]) || seg.endsWith('.partial')) return false;
  }
  return true;
}

export function utf8(text: string): Uint8Array {
  return enc.encode(text);
}

/** Strict UTF-8 decode: a note that is not valid UTF-8 is reported as damaged. */
export function fromUtf8(data: Uint8Array): string {
  try {
    return dec.decode(data);
  } catch {
    throw new EncryptionError('damaged', 'The decrypted note is not valid UTF-8 text.');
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
