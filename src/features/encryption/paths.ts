import { basename, dirname, joinPath } from '@/core/path';
import { ENCRYPTED_EXT, KEY_FILE, LOCK_FILE } from './lockFormat';

const SUFFIX = '.' + ENCRYPTED_EXT;

/** Dot files (lock files, temporary files) are never encrypted data. */
export const isEncrypted = (path: string): boolean => {
  const name = basename(path);
  return name.toLowerCase().endsWith(SUFFIX) && name.length > SUFFIX.length && !name.startsWith('.');
};
/** `Plans.md.age`, and sync conflict copies such as `Plans.md.sync-conflict-20261209-101500-ABCDEFG.age`. */
export const isEncryptedNote = (path: string): boolean => isEncrypted(path) && /\.(md|markdown)(\.sync-conflict-[^/]*)?\.age$/i.test(path);
export const encryptedPath = (path: string): string => path + SUFFIX;
export const plainPath = (path: string): string => (isEncrypted(path) ? path.slice(0, -SUFFIX.length) : path);

/** "Plans" for "Ideas/Plans.md.age", "scan.pdf" for "scan.pdf.age". */
export function displayName(path: string): string {
  const name = basename(plainPath(path)).replace(/\.sync-conflict-[^/]*$/i, '');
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

/**
 * The encrypted notes `path` may be a copy of, most likely first: sync conflict copies (Syncthing,
 * Dropbox, Tessera's own " (conflict ...)"), and the " 2" and " (1)" copies of iCloud, Google
 * Drive and file managers. A copy of a note with its own lock shares that lock.
 */
export function copyOrigin(path: string): string[] {
  if (!isEncrypted(path)) return [];
  const dir = dirname(path);
  const name = basename(plainPath(path));
  const out: string[] = [];
  const add = (n: string) => n && n !== name && out.push(joinPath(dir, encryptedPath(n)));
  add(name.replace(/\.sync-conflict-[^/]*$/i, ''));
  const m = /^(.*?)(\.[^.]+)?$/.exec(name)!;
  const [stem, ext = ''] = [m[1], m[2]];
  for (const re of [/ \(conflict[^)]*\)$/i, / \([^)]*conflicted copy[^)]*\)$/i, / \(\d+\)$/, / \d+$/]) {
    const base = stem.replace(re, '');
    if (base !== stem) add(base + ext);
  }
  return out;
}
