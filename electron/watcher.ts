import fs from 'node:fs';
import path from 'node:path';
import type { FsEvent } from '../src/core/fs/VaultFS';
import { isHiddenPath, relativeInside } from './pathGuards';
import { listAll, toFileStat } from './fsOps';

export const WATCH_DEBOUNCE_MS = 100;

/** The one hidden file the renderer wants events for; the vault index ignores every other dot path. */
const KEYBINDINGS_PATH = '.tessera/keybindings.json';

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
): () => void {
  const base = path.resolve(root);
  const dirty = new Set<string>();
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
    for (const rel of paths) {
      try {
        const st = toFileStat(await fs.promises.stat(path.join(base, rel)));
        events.push({ type: seen.has(rel) ? 'modify' : 'create', path: rel, stat: st });
        seen.add(rel);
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
      const rel = relativeInside(base, path.join(base, filename.toString()));
      if (!rel || (isHiddenPath(rel) && rel !== KEYBINDINGS_PATH)) return;
      dirty.add(rel);
      schedule();
    });
    watcher.on('error', () => {});
  } catch {
    // Folder vanished or the platform lacks recursive watching; the renderer still works without events.
  }

  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
}
