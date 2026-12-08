/**
 * The name that keys a vault's IndexedDB databases and similar per-vault caches. Local vaults keep their
 * plain name, so caches written by earlier versions stay valid. A remote vault is keyed by its registry id,
 * because a remote and a local vault can share a name and their notes differ.
 */
export function cacheNameFor(name: string, remoteId?: string | null): string {
  return remoteId ? `remote:${remoteId}` : name;
}

/** `cacheNameFor` for a file system; only the `remote` adapter exposes the registry id (as `vault.id`). */
export function vaultCacheName(fs: { kind?: unknown; name: string; vault?: { id?: unknown } }): string {
  const id = fs.vault?.id;
  return cacheNameFor(fs.name, fs.kind === 'remote' && typeof id === 'string' ? id : null);
}
