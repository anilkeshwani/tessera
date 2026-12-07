import { createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { CONFIG_DIR } from '@/core/settings';
import {
  addItem, findByTarget, parseBookmarks, removeItem, renamePaths, serializeBookmarks, type BookmarkFile, type BookmarkItem,
} from './tree';

export const BOOKMARKS_FILE = `${CONFIG_DIR}/bookmarks.json`;

export interface BookmarkStore {
  items: Accessor<BookmarkItem[]>;
  loaded: Accessor<boolean>;
  update(fn: (items: BookmarkItem[]) => BookmarkItem[]): void;
  flush(): Promise<void>;
  dispose(): void;
}

const stores = new WeakMap<App, ReturnType<typeof createSignal<BookmarkStore | undefined>>>();
/** Store of the most recently set up feature, for `isBookmarked(path)` calls that have no App at hand. */
let current: BookmarkStore | null = null;

export function bookmarkStore(app: App): BookmarkStore | undefined {
  return slot(app)[0]();
}

function slot(app: App) {
  let signal = stores.get(app);
  if (!signal) stores.set(app, (signal = createSignal<BookmarkStore>()));
  return signal;
}

/** Loads `.tessera/bookmarks.json` and saves changes after a short debounce. Unknown top-level keys survive. */
export function createBookmarkStore(app: App): BookmarkStore {
  const [items, setItems] = createSignal<BookmarkItem[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  let rest: Omit<BookmarkFile, 'items'> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let disposed = false;

  const flush = async () => {
    clearTimeout(timer);
    if (!dirty) return;
    dirty = false;
    try {
      await app.fs.writeText(BOOKMARKS_FILE, serializeBookmarks({ ...rest, items: items() }));
    } catch (err) {
      console.error('could not save bookmarks', err);
      app.ui.notice('Could not save bookmarks', { kind: 'error' });
    }
  };

  void (async () => {
    try {
      const text = (await app.fs.stat(BOOKMARKS_FILE)) ? await app.fs.readText(BOOKMARKS_FILE) : null;
      const file = parseBookmarks(text);
      const { items: loadedItems, ...others } = file;
      rest = others;
      // Edits made before the file finished loading win over the empty initial list.
      if (!dirty) setItems(loadedItems);
    } catch (err) {
      console.warn('bookmarks file is unreadable', err);
    }
    if (!disposed) setLoaded(true);
  })();

  const offRename = app.vault.on('rename', (entry, old) => {
    const next = renamePaths(items(), old, entry.path);
    if (JSON.stringify(next) !== JSON.stringify(items())) store.update(() => next);
  });

  const store: BookmarkStore = {
    items,
    loaded,
    update(fn) {
      setItems(fn(items()));
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), 300);
    },
    flush,
    dispose() {
      disposed = true;
      offRename();
      void flush();
      if (current === store) current = null;
      // Re-enabling the feature can create the next store before this one is disposed.
      if (slot(app)[0]() === store) slot(app)[1](undefined);
    },
  };
  slot(app)[1](store);
  current = store;
  return store;
}

/** Adds a file bookmark, or removes it when the file is already bookmarked. Returns the new state. */
export function toggleBookmark(app: App, path: string, subpath = ''): boolean {
  const store = bookmarkStore(app);
  if (!store) return false;
  const target = { type: 'file' as const, path, subpath };
  const existing = findByTarget(store.items(), target);
  if (existing) {
    store.update((l) => removeItem(l, existing.id));
    return false;
  }
  store.update((l) => addItem(l, { type: 'file', path, ...(subpath ? { subpath } : {}) }));
  return true;
}

/** True when a file bookmark for `path` exists. Reactive inside Solid computations. */
export function isBookmarked(path: string, app?: App): boolean {
  const store = (app && bookmarkStore(app)) || current;
  return !!store && !!findByTarget(store.items(), { type: 'file', path, subpath: '' });
}

export function bookmarkSearch(app: App, query: string): void {
  const store = bookmarkStore(app);
  const q = query.trim();
  if (!store || !q) return;
  if (findByTarget(store.items(), { type: 'search', query: q })) {
    app.ui.notice('This search is already bookmarked');
    return;
  }
  store.update((l) => addItem(l, { type: 'search', query: q }));
  app.ui.notice('Search bookmarked');
}
