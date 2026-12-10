declare const __SHELL__: 'web' | 'electron' | 'capacitor';

const PREFIX = /^tessera:(?:settings|layout)-stash:[a-z]+:/;

/**
 * The vault's stable id, like `vaultCacheId` in `skin/bootCache.ts`: names are reused (web vaults are
 * called "Tessera demo" again after a delete), ids are not. Null for a file system without one.
 */
function stashId(fs: { kind?: unknown; vaultId?: unknown; vault?: { id?: unknown } }): string | null {
  const id = fs.vaultId ?? fs.vault?.id;
  return typeof fs.kind === 'string' && typeof id === 'string' && id ? `${fs.kind}:${id}` : null;
}

/**
 * The localStorage key of a vault file's pagehide stash, or null where there is none: Electron flushes
 * on window close and quit, and a vault without an id has nothing to key by.
 */
export function stashKey(what: 'settings' | 'layout', fs: object, file: string): string | null {
  const id = __SHELL__ === 'electron' ? null : stashId(fs);
  return id && `tessera:${what}-stash:${id}:${file}`;
}

/** False when storage is blocked, where even reading it throws. */
export function hasStash(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

/** Removes one stash. */
export function dropStash(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Blocked storage has no stash to drop.
  }
}

/** Removes every stash of the vault with this registry id, for a vault that is forgotten or deleted. */
export function dropVaultStashes(vaultId: string): void {
  try {
    for (const k of Object.keys(localStorage)) {
      const m = PREFIX.exec(k);
      if (m && k.startsWith(`${vaultId}:`, m[0].length)) localStorage.removeItem(k);
    }
  } catch {
    // Blocked storage has no stash to drop.
  }
}
