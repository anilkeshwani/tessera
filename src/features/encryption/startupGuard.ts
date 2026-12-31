import type { VaultFS } from '@/core/fs/VaultFS';
import { basename, dirname, joinPath, normalizePath } from '@/core/path';
import type { Vault } from '@/core/vault';

import { KEY_FILE, LOCK_FILE } from './lockNames';

// Part of the entry bundle: the guard must exist before the encryption feature loads.
const LOCK_NAMES = [LOCK_FILE, KEY_FILE] as const;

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

/** Sent to the window when this window changes the list under `lockRootsKey`. Other windows get a storage event. */
export const LOCK_ROOTS_EVENT = 'tessera:lock-roots';
export const lockRootsKey = (vault: Vault) => `tessera-encryption-roots:${vault.cacheName}`;

/**
 * Folder locks this device knows, kept where the startup code can read them without loading the
 * feature: a pinned lock whose lock files were deleted has no other trace on disk.
 */
export function rememberLockRoots(vault: Vault, roots: string[]): void {
  try {
    const list = JSON.stringify(roots);
    if (localStorage.getItem(lockRootsKey(vault)) === list) return;
    localStorage.setItem(lockRootsKey(vault), list);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(LOCK_ROOTS_EVENT));
  } catch {
    // No storage (private mode, tests): the feature itself still knows the pins once it has loaded.
  }
}

function inKnownRoot(vault: Vault, path: string): boolean {
  try {
    const roots = JSON.parse(localStorage.getItem(lockRootsKey(vault)) ?? '[]') as string[];
    return roots.some((r) => !r || path === r || path.startsWith(`${r}/`));
  } catch {
    return false;
  }
}

const NOT_STARTED = 'Encryption did not start, so Tessera does not write next to a lock.';

/**
 * Guards writes from startup until the encryption feature takes over (it replaces `vault.guard`
 * and wraps the storage itself). A write next to a lock file, through the vault or straight to
 * its storage, waits for the feature to load and decide; any other write goes through after a
 * few `stat` calls. The vault's own dot folders at its root (settings, trash) are not checked.
 */
export function installStartupGuard(vault: Vault, ensure: () => Promise<void>): () => void {
  let on = true;
  const pre: NonNullable<Vault['guard']> = (op, path, data, from) => {
    const target = canonicalPath(vault, path, op !== 'rename');
    return lockFileNear(vault.fs, op === 'folder' ? joinPath(target, 'x') : target).then(async (near) => {
      if (!near && !inKnownRoot(vault, target)) return undefined;
      await ensure();
      const g = vault.guard;
      if (!g || g === pre) throw new Error(NOT_STARTED);
      return g(op, path, data, from);
    });
  };
  if (!vault.guard) vault.guard = pre;
  const waiting = () => on && vault.guard === pre;
  type W = (...a: any[]) => Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const fs = vault.fs as unknown as Record<string, W>;
  for (const k of ['writeText', 'writeBinary', 'rename', 'mkdir']) {
    const orig = fs[k];
    fs[k] = async (...a) => {
      const p = normalizePath(a[k === 'rename' ? 1 : 0]);
      if (waiting() && !/^\.[^/]*\//.test(p)) {
        const at = canonicalPath(vault, p, k !== 'rename');
        if ((await lockFileNear(vault.fs, k === 'mkdir' ? joinPath(at, 'x') : at)) || inKnownRoot(vault, at)) {
          await ensure();
          if (waiting()) throw new Error(NOT_STARTED);
          // The feature wrapped the storage meanwhile; its check runs first and comes back here.
          return fs[k](...a);
        }
      }
      return orig.apply(fs, a);
    };
  }
  return () => {
    on = false;
    if (vault.guard === pre) vault.guard = undefined;
  };
}
