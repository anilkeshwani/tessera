import { normalizePath } from '@/core/path';

/** The parts of the encryption format the UI thread needs; no cryptography here. */

export const FORMAT_VERSION = 1;
export const HEADER_VERSION = 1;
export const SCRYPT_LOG_N = 18;
export const LOCK_FILE = '.tessera-lock';
export const KEY_FILE = '.tessera-key.age';
export const ENCRYPTED_EXT = 'age';
export const MAX_HEADER_BYTES = 2048;
export const KEY_FILE_MAGIC = '# tessera-lock-key';
export const HEADER_PREFIX = 'tessera: ';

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
    readonly kind: DecryptFailure | 'unsupported' | 'untrusted',
    message: string,
  ) {
    super(message);
    this.name = 'EncryptionError';
  }
}

export const damaged = (msg: string) => new EncryptionError('damaged', msg);

export function parseNames(v: unknown): NamesMode {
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
export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}

const UNSAFE_CHARS = /[\\:\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\u2044\u2215\u2216\u29f8\u29f9\ufe68]/;
const RESERVED = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])$/i;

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
