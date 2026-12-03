import type { DirEntry, FileStat, FsEvent } from '@/core/fs/VaultFS';

/** Builds the path to stat map that `diffSnapshots` compares against. */
export function toSnapshot(entries: DirEntry[]): Map<string, FileStat> {
  return new Map(entries.map((e) => [e.path, e.stat]));
}

/**
 * Compares a previous snapshot with a fresh listing and returns the changes. Files count as modified
 * when mtime or size differ. Folder mtimes change whenever a child does, so only their creation
 * and removal are reported.
 */
export function diffSnapshots(prev: Map<string, FileStat>, next: DirEntry[]): FsEvent[] {
  const events: FsEvent[] = [];
  const seen = new Set<string>();
  for (const { path, stat } of next) {
    seen.add(path);
    const old = prev.get(path);
    if (!old) events.push({ type: 'create', path, stat });
    else if (stat.type === 'file' && (old.mtime !== stat.mtime || old.size !== stat.size)) events.push({ type: 'modify', path, stat });
  }
  for (const path of prev.keys()) if (!seen.has(path)) events.push({ type: 'delete', path });
  return events;
}
