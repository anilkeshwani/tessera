import fs from 'node:fs';
import path from 'node:path';
import type { FsEvent } from '../src/core/fs/VaultFS';
import { diskRelativeInside, isHiddenPath } from './pathGuards';
import { listAll, listAllDisk, toFileStat } from './fsOps';

export const WATCH_DEBOUNCE_MS = 100;

/** The one hidden file the renderer wants events for; the vault index ignores every other dot path. */
const KEYBINDINGS_PATH = '.tessera/keybindings.json';

/**
 * Health of a vault watcher. 'degraded' means some folders went unwatched, as when Linux runs out of
 * inotify watches (ENOSPC); 'failed' means no events will arrive.
 */
export interface WatchStatus {
  state: 'ok' | 'degraded' | 'failed';
  reason?: string;
}

function describe(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  return err?.code ? `${err.code}: ${err.message}` : String(err?.message ?? e);
}

/**
 * Recursive watcher over a vault folder. `fs.watch` events are hints: names can be missing and an
 * atomic save shows up as a rename. So the watcher collects paths, waits for 100 ms of quiet,
 * then re-stats each path and compares with the set of paths it has seen to classify the change.
 */
export function watchVault(
  root: string,
  emit: (events: FsEvent[]) => void,
  debounceMs = WATCH_DEBOUNCE_MS,
  initialPaths?: Iterable<string>,
  onStatus?: (status: WatchStatus) => void,
): () => void {
  const base = path.resolve(root);
  // NFC path (the wire form) to the name on disk, which differs for an NFD name on Linux.
  const dirty = new Map<string, string>();
  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  // The renderer lists the vault just before it starts watching; reusing that listing saves a second
  // stat of every file and the garbage it leaves in the main process.
  const seen = new Set<string>(initialPaths ?? []);
  const seeded = initialPaths
    ? Promise.resolve()
    : listAll(base).then(
        (entries) => entries.forEach((e) => seen.add(e.path)),
        () => {},
      );

  const flush = async () => {
    timer = null;
    await seeded;
    const paths = [...dirty];
    dirty.clear();
    const events: FsEvent[] = [];
    // Paths this batch already reported as part of a new folder.
    const listed = new Set<string>();
    for (const [rel, disk] of paths) {
      if (listed.has(rel)) continue;
      try {
        // The NFC spelling first: it is the entry the listing shows when both spellings exist.
        const st = toFileStat(await fs.promises.stat(path.join(base, rel)).catch((e) => {
          if (disk === rel) throw e;
          return fs.promises.stat(path.join(base, disk));
        }));
        const known = seen.has(rel);
        events.push({ type: known ? 'modify' : 'create', path: rel, stat: st });
        seen.add(rel);
        // A folder moved or renamed into place arrives as one event, so what it holds is listed here.
        // A full listing does not enter a symlinked folder, and neither does this.
        if (!known && st.type === 'folder' && !isHiddenPath(rel)) {
          const abs = path.join(base, disk);
          const inside = (await fs.promises.lstat(abs)).isSymbolicLink() ? [] : await listAllDisk(abs);
          for (const e of inside) {
            const child = `${rel}/${e.path}`;
            if (seen.has(child)) continue;
            seen.add(child);
            listed.add(child);
            events.push({ type: 'create', path: child, stat: e.stat });
          }
        }
      } catch {
        if (seen.delete(rel)) events.push({ type: 'delete', path: rel });
      }
    }
    if (!closed && events.length) emit(events);
  };

  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flush(), debounceMs);
  };

  let watcher: fs.FSWatcher | null = null;
  try {
    watcher = fs.watch(base, { recursive: true, persistent: false }, (_type, filename) => {
      if (closed || !filename) return;
      const disk = diskRelativeInside(base, path.join(base, filename.toString()));
      if (!disk || (isHiddenPath(disk) && disk !== KEYBINDINGS_PATH)) return;
      dirty.set(disk.normalize('NFC'), disk);
      schedule();
    });
    watcher.on('error', (e: NodeJS.ErrnoException) => {
      if (closed) return;
      const limit = e?.code === 'ENOSPC' || e?.code === 'EMFILE';
      onStatus?.({ state: limit ? 'degraded' : 'failed', reason: describe(e) });
    });
    onStatus?.({ state: 'ok' });
  } catch (e) {
    // Folder vanished or the platform lacks recursive watching; the renderer still works without events.
    onStatus?.({ state: 'failed', reason: describe(e) });
  }

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
}
