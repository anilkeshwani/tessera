import type { VaultFS } from '@/core/fs/VaultFS';
import { basename, dirname, joinPath, normalizePath } from '@/core/path';
import type { Vault } from '@/core/vault';

// Loaded with the entry bundle, so it imports nothing from the encryption feature. The two names
// equal LOCK_FILE and KEY_FILE in lockFormat.ts (a test checks this).
export const LOCK_NAMES = ['.tessera-lock', '.tessera-key.age'] as const;

const AGE_MAGIC = 'age-encryption.org/v1\n';

/** Binary age data, judged by its first line. Text is never taken for ciphertext. */
export function isCiphertext(d: string | Uint8Array | undefined): boolean {
  return d instanceof Uint8Array && d.length >= AGE_MAGIC.length && new TextDecoder().decode(d.subarray(0, AGE_MAGIC.length)) === AGE_MAGIC;
}

/**
 * `path` spelled the way the vault already spells it. Each folder segment that names an existing
 * folder in another case, another Unicode form or with trailing dots or spaces (which macOS and
 * Windows disks treat as the same folder) takes that folder's spelling. An exact match always
 * wins, so a separate `journal/` beside `Journal/` on a case-sensitive disk stays separate. With
 * `leaf`, the last segment is matched too; a rename target keeps its own spelling.
 */
export function canonicalPath(vault: Vault, path: string, leaf = true): string {
  const segs = normalizePath(path).split('/');
  let cur = '';
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const want = cur ? `${cur}/${seg}` : seg;
    if (i === segs.length - 1 && !leaf) return want;
    if (vault.get(want)) {
      cur = want;
      continue;
    }
    const trimmed = seg.replace(/[. ]+$/, '');
    const hit = vault.findCaseInsensitive(want) ?? (trimmed && trimmed !== seg ? vault.findCaseInsensitive(cur ? `${cur}/${trimmed}` : trimmed) : undefined);
    cur = hit ? hit.path : want;
  }
  return cur;
}

/** Whether a lock file sits in a folder above `path`, or beside it for an encrypted note. Reads the disk; rejects when it cannot tell. */
export async function lockFileNear(fs: VaultFS, path: string): Promise<boolean> {
  const probes: string[] = [];
  const name = basename(path);
  if (/\.age$/i.test(name)) probes.push(joinPath(dirname(path), `.${name}${LOCK_NAMES[0]}`));
  for (let d = dirname(path); ; d = dirname(d)) {
    for (const n of LOCK_NAMES) probes.push(joinPath(d, n));
    if (!d) break;
  }
  // Only "not found" means no lock. Any other error (offline, busy, no permission) rejects, so the write is refused.
  const notFound = (err: unknown) => (err as { code?: unknown } | null)?.code === 'ENOENT' || /\bENOENT\b/.test(String(err));
  const found = await Promise.all(
    probes.map((p) =>
      fs.stat(p).then(
        (s) => !!s,
        (err) => {
          if (notFound(err)) return false;
          throw err;
        },
      ),
    ),
  );
  return found.some(Boolean);
}

/**
 * Guards vault writes from startup until the encryption feature takes over (it replaces
 * `vault.guard`). A write next to a lock file waits for the feature to load and decide; any
 * other write goes through after a few `stat` calls.
 */
export function installStartupGuard(vault: Vault, ensure: () => Promise<void>): () => void {
  const pre: NonNullable<Vault['guard']> = (op, path, data, from) => {
    if (op !== 'rename' && op !== 'folder' && op !== 'restore' && isCiphertext(data)) return undefined;
    const target = canonicalPath(vault, path, op !== 'rename');
    return lockFileNear(vault.fs, op === 'folder' ? joinPath(target, 'x') : target).then(async (near) => {
      if (!near) return undefined;
      await ensure();
      const g = vault.guard;
      if (!g || g === pre) throw new Error('Encryption did not start, so Tessera does not write next to a lock.');
      return g(op, path, data, from);
    });
  };
  if (!vault.guard) vault.guard = pre;
  return () => {
    if (vault.guard === pre) vault.guard = undefined;
  };
}
