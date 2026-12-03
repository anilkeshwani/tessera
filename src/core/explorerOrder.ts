import type { VaultFS } from './fs/VaultFS';
import { basename, dirname, isInside } from './path';
import { CONFIG_DIR, EXPLORER_ORDER_FILE } from './settings';

/** Folder path ("" is the vault root) to the names of its children, in the order the user chose. */
export type FolderOrders = Record<string, string[]>;

/**
 * Manual order of the file explorer, persisted in `.tessera/explorer-order.json`. A folder without
 * an entry, and names missing from its entry, fall back to the explorer's default order: after the
 * listed names, or before them when `newItemsOnTop` is set. Names that no longer exist are ignored
 * when sorting and dropped the next time the folder's order is written.
 */
export class ExplorerOrder {
  private orders: FolderOrders = {};
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<(folders: string[]) => void>();
  /** Bumped on every change, for cache keys. */
  version = 0;

  constructor(private fs: VaultFS, private file = EXPLORER_ORDER_FILE, private debounceMs = 400) {}

  async load(): Promise<void> {
    try {
      if (!(await this.fs.stat(this.file))) return;
      const raw: unknown = JSON.parse(await this.fs.readText(this.file));
      const next: FolderOrders = {};
      if (raw && typeof raw === 'object') {
        for (const [folder, names] of Object.entries(raw as Record<string, unknown>)) {
          if (Array.isArray(names)) next[folder] = [...new Set(names.filter((n): n is string => typeof n === 'string' && !!n))];
        }
      }
      this.orders = next;
      this.version++;
    } catch (err) {
      console.warn('explorer order file is unreadable, using the default order', err);
    }
  }

  /** Called with the folders whose order changed. */
  onChange(fn: (folders: string[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get(folder: string): readonly string[] | undefined {
    return this.orders[folder];
  }

  has(folder: string): boolean {
    return folder in this.orders;
  }

  /** Replaces a folder's order. An order that equals the current one writes nothing. */
  set(folder: string, names: string[]): void {
    const cur = this.orders[folder];
    if (cur && cur.length === names.length && cur.every((n, i) => n === names[i])) return;
    this.orders[folder] = [...names];
    this.touch([folder]);
  }

  reset(folder: string): void {
    if (!(folder in this.orders)) return;
    delete this.orders[folder];
    this.touch([folder]);
  }

  /** Follows a rename or move: re-keys the folder's own order and its subfolders' and fixes the parent's list. */
  rename(oldPath: string, newPath: string): void {
    const changed: string[] = [];
    for (const key of Object.keys(this.orders)) {
      if (key === oldPath || isInside(key, oldPath)) {
        this.orders[newPath + key.slice(oldPath.length)] = this.orders[key];
        delete this.orders[key];
        changed.push(key, newPath + key.slice(oldPath.length));
      }
    }
    const from = dirname(oldPath);
    const list = this.orders[from];
    const idx = list ? list.indexOf(basename(oldPath)) : -1;
    if (list && idx >= 0) {
      if (from === dirname(newPath)) list[idx] = basename(newPath);
      else list.splice(idx, 1);
      if (!list.length) delete this.orders[from];
      changed.push(from);
    }
    if (changed.length) this.touch(changed);
  }

  /** Forgets a deleted path and everything below it. */
  remove(path: string): void {
    const changed: string[] = [];
    for (const key of Object.keys(this.orders)) {
      if (key === path || isInside(key, path)) {
        delete this.orders[key];
        changed.push(key);
      }
    }
    const parent = dirname(path);
    const list = this.orders[parent];
    const idx = list ? list.indexOf(basename(path)) : -1;
    if (list && idx >= 0) {
      list.splice(idx, 1);
      if (!list.length) delete this.orders[parent];
      changed.push(parent);
    }
    if (changed.length) this.touch(changed);
  }

  private touch(folders: string[]): void {
    this.version++;
    this.dirty = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.debounceMs);
    for (const fn of this.listeners) fn(folders);
  }

  /** Writes the file now when something changed since the last write. */
  async flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty) return;
    this.dirty = false;
    try {
      await this.fs.mkdir(CONFIG_DIR).catch(() => {});
      await this.fs.writeText(this.file, JSON.stringify(this.orders, null, 2));
    } catch (err) {
      this.dirty = true;
      console.error('could not save the explorer order', err);
    }
  }

  dispose(): void {
    void this.flush();
    this.listeners.clear();
  }
}

/**
 * Sorts a folder's children. Listed names come first in their stored order; unlisted ones follow
 * (or precede, with `unlistedFirst`) in the order `fallback` gives. Does not mutate `items`.
 */
export function sortManual<T extends { name: string }>(
  items: readonly T[], order: readonly string[] | undefined, fallback: (a: T, b: T) => number, unlistedFirst = false,
): T[] {
  const rank = new Map<string, number>();
  if (order) order.forEach((n, i) => rank.set(n, i));
  const listed: T[] = [];
  const unlisted: T[] = [];
  for (const it of items) (rank.has(it.name) ? listed : unlisted).push(it);
  listed.sort((a, b) => rank.get(a.name)! - rank.get(b.name)!);
  unlisted.sort(fallback);
  return unlistedFirst ? [...unlisted, ...listed] : [...listed, ...unlisted];
}

/** `names` with `moved` taken out and put before `anchor` (or after it, or at the end when `anchor` is null). */
export function placeNames(names: readonly string[], moved: readonly string[], anchor: string | null, where: 'before' | 'after' = 'before'): string[] {
  const set = new Set(moved);
  if (anchor !== null && set.has(anchor)) return [...names];
  const rest = names.filter((n) => !set.has(n));
  const at = anchor === null ? rest.length : rest.indexOf(anchor);
  if (at < 0) return [...rest, ...moved];
  const i = where === 'after' ? at + 1 : at;
  return [...rest.slice(0, i), ...moved, ...rest.slice(i)];
}

/** Moves the `selected` names one place up or down among `names`; a selected block moves together and stops at the edge. */
export function stepNames(names: readonly string[], selected: ReadonlySet<string>, dir: -1 | 1): string[] {
  const out = [...names];
  const idx = out.map((_, i) => i);
  if (dir === 1) idx.reverse();
  for (const i of idx) {
    const j = i + dir;
    if (!selected.has(out[i]) || j < 0 || j >= out.length || selected.has(out[j])) continue;
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
