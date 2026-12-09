import { normalizePath } from '@/core/path';
import type { VaultFS } from './VaultFS';

const outside = new WeakMap<VaultFS, Map<string, number>>();

/**
 * Runs `write`, a write of `path` that arrives from elsewhere (another device through the Git
 * sync). A write guard on `fs` lets it through and treats the file like one a sync tool put
 * there; for the encryption feature that means it is flagged as unencrypted, never refused.
 */
export async function writeFromOutside<T>(fs: VaultFS, path: string, write: () => Promise<T>): Promise<T> {
  const key = normalizePath(path);
  let marks = outside.get(fs);
  if (!marks) outside.set(fs, (marks = new Map()));
  marks.set(key, (marks.get(key) ?? 0) + 1);
  try {
    return await write();
  } finally {
    const n = (marks.get(key) ?? 1) - 1;
    if (n) marks.set(key, n);
    else marks.delete(key);
  }
}

/** True while a `writeFromOutside` of `path` runs. */
export function isFromOutside(fs: VaultFS, path: string): boolean {
  return !!outside.get(fs)?.has(normalizePath(path));
}
