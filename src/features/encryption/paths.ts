import { basename, dirname, joinPath } from '@/core/path';
import { ENCRYPTED_EXT, KEY_FILE, LOCK_FILE } from './format';

const SUFFIX = '.' + ENCRYPTED_EXT;

export const isEncrypted = (path: string): boolean => path.toLowerCase().endsWith(SUFFIX) && basename(path).length > SUFFIX.length;
export const isEncryptedNote = (path: string): boolean => /\.(md|markdown)\.age$/i.test(path);
export const encryptedPath = (path: string): string => path + SUFFIX;
export const plainPath = (path: string): string => (isEncrypted(path) ? path.slice(0, -SUFFIX.length) : path);

/** "Plans" for "Ideas/Plans.md.age", "scan.pdf" for "scan.pdf.age". */
export function displayName(path: string): string {
  const name = basename(plainPath(path));
  return /\.(md|markdown)$/i.test(name) ? name.replace(/\.(md|markdown)$/i, '') : name;
}

/** Lock files of a folder lock. */
export const folderLockFiles = (folder: string) => ({ lock: joinPath(folder, LOCK_FILE), key: joinPath(folder, KEY_FILE) });

/** Lock files of a note lock: hidden siblings named after the encrypted note. */
export function noteLockFiles(encrypted: string) {
  const dir = dirname(encrypted);
  const name = basename(encrypted);
  return { lock: joinPath(dir, `.${name}${LOCK_FILE}`), key: joinPath(dir, `.${name}${KEY_FILE}`) };
}

/** Hidden temporary sibling a conversion writes before the atomic rename. */
export function partialPath(target: string): string {
  return joinPath(dirname(target), `.${basename(target)}.partial`);
}

/** 26 random base32 characters, the on-disk name of a file under a hidden-names lock. */
export function randomId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  const bytes = crypto.getRandomValues(new Uint8Array(26));
  let out = '';
  for (const b of bytes) out += alphabet[b & 31];
  return out;
}
