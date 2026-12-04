export type BookmarkKind = 'file' | 'folder' | 'search' | 'graph' | 'url' | 'group';

export interface BookmarkItem {
  /** Stable per-item id so drag and drop and rename can address items. Persisted. */
  id: string;
  type: BookmarkKind;
  title?: string;
  /** file and folder. */
  path?: string;
  /** file: "#Heading" or "#^blockid". */
  subpath?: string;
  query?: string;
  url?: string;
  items?: BookmarkItem[];
  ctime?: number;
  /** Fields this code does not know are kept when saving. */
  [extra: string]: unknown;
}

export interface BookmarkFile {
  items: BookmarkItem[];
  [extra: string]: unknown;
}

const KINDS = new Set<string>(['file', 'folder', 'search', 'graph', 'url', 'group']);

let counter = 0;
export function newId(): string {
  counter++;
  return `${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function normalizeItem(raw: unknown): BookmarkItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.type !== 'string' || !KINDS.has(r.type)) return null;
  const item = { ...r, id: typeof r.id === 'string' && r.id ? r.id : newId() } as BookmarkItem;
  if (item.type === 'group') item.items = normalizeList(r.items);
  return item;
}

function normalizeList(raw: unknown): BookmarkItem[] {
  if (!Array.isArray(raw)) return [];
  const out: BookmarkItem[] = [];
  for (const r of raw) {
    const it = normalizeItem(r);
    if (it) out.push(it);
  }
  return out;
}

/** Reads a bookmarks file leniently: invalid JSON gives an empty list, unknown items and fields are dropped or kept. */
export function parseBookmarks(text: string | null): BookmarkFile {
  if (!text) return { items: [] };
  try {
    const raw = JSON.parse(text);
    if (raw && typeof raw === 'object') return { ...(raw as object), items: normalizeList((raw as { items?: unknown }).items) };
  } catch {
    // Fall through to an empty list.
  }
  return { items: [] };
}

export function serializeBookmarks(file: BookmarkFile): string {
  return JSON.stringify(file, null, 2);
}

export interface Located {
  item: BookmarkItem;
  parent: BookmarkItem[];
  index: number;
  parentGroup: BookmarkItem | null;
}

export function locate(items: BookmarkItem[], id: string, group: BookmarkItem | null = null): Located | null {
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.id === id) return { item: it, parent: items, index: i, parentGroup: group };
    if (it.type === 'group' && it.items) {
      const found = locate(it.items, id, it);
      if (found) return found;
    }
  }
  return null;
}

/** Every item below `root`, depth first. */
export function walk(items: BookmarkItem[], fn: (item: BookmarkItem, depth: number) => void, depth = 0): void {
  for (const it of items) {
    fn(it, depth);
    if (it.type === 'group' && it.items) walk(it.items, fn, depth + 1);
  }
}

function clone(items: BookmarkItem[]): BookmarkItem[] {
  return structuredClone(items);
}

/** Adds an item at the end of a group, or of the top level when `groupId` is null. */
export function addItem(items: BookmarkItem[], item: Omit<BookmarkItem, 'id'> & { id?: string }, groupId: string | null = null): BookmarkItem[] {
  const next = clone(items);
  const full = { ...item, id: item.id ?? newId() } as BookmarkItem;
  if (full.type === 'group' && !full.items) full.items = [];
  const target = groupId ? locate(next, groupId)?.item.items : next;
  (target ?? next).push(full);
  return next;
}

export function removeItem(items: BookmarkItem[], id: string): BookmarkItem[] {
  const next = clone(items);
  const loc = locate(next, id);
  if (loc) loc.parent.splice(loc.index, 1);
  return next;
}

export function updateItem(items: BookmarkItem[], id: string, patch: Partial<BookmarkItem>): BookmarkItem[] {
  const next = clone(items);
  const loc = locate(next, id);
  if (loc) {
    Object.assign(loc.item, patch);
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete loc.item[k];
  }
  return next;
}

export type DropWhere = 'before' | 'after' | 'inside';

/**
 * Moves an item next to or into another. Returns the input unchanged when the move would put a
 * group inside itself or the ids are unknown.
 */
export function moveItem(items: BookmarkItem[], id: string, targetId: string, where: DropWhere): BookmarkItem[] {
  if (id === targetId) return items;
  const next = clone(items);
  const src = locate(next, id);
  if (!src) return items;
  if (src.item.type === 'group' && locate(src.item.items ?? [], targetId)) return items;
  const probe = locate(next, targetId);
  if (!probe) return items;
  if (where === 'inside' && probe.item.type !== 'group') where = 'after';
  src.parent.splice(src.index, 1);
  const tgt = locate(next, targetId)!;
  if (where === 'inside') {
    (tgt.item.items ??= []).push(src.item);
  } else {
    tgt.parent.splice(tgt.index + (where === 'after' ? 1 : 0), 0, src.item);
  }
  return next;
}

/** Moves an item one step up or down among its siblings. */
export function nudgeItem(items: BookmarkItem[], id: string, delta: -1 | 1): BookmarkItem[] {
  const next = clone(items);
  const loc = locate(next, id);
  if (!loc) return items;
  const to = loc.index + delta;
  if (to < 0 || to >= loc.parent.length) return items;
  [loc.parent[loc.index], loc.parent[to]] = [loc.parent[to], loc.parent[loc.index]];
  return next;
}

export interface BookmarkRow {
  item: BookmarkItem;
  depth: number;
}

/** Rows for display: groups in `collapsed` hide their children. */
export function visibleBookmarks(items: BookmarkItem[], collapsed: ReadonlySet<string>): BookmarkRow[] {
  const rows: BookmarkRow[] = [];
  const rec = (list: BookmarkItem[], depth: number) => {
    for (const item of list) {
      rows.push({ item, depth });
      if (item.type === 'group' && !collapsed.has(item.id)) rec(item.items ?? [], depth + 1);
    }
  };
  rec(items, 0);
  return rows;
}

/** Same target, ignoring title and id. Used to avoid duplicates and to toggle. */
export function sameTarget(a: BookmarkItem, b: Pick<BookmarkItem, 'type' | 'path' | 'subpath' | 'query' | 'url'>): boolean {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'file': return a.path === b.path && (a.subpath ?? '') === (b.subpath ?? '');
    case 'folder': return a.path === b.path;
    case 'search': return a.query === b.query;
    case 'url': return a.url === b.url;
    case 'graph': return true;
    default: return false;
  }
}

export function findByTarget(items: BookmarkItem[], target: Pick<BookmarkItem, 'type' | 'path' | 'subpath' | 'query' | 'url'>): BookmarkItem | null {
  let found: BookmarkItem | null = null;
  walk(items, (it) => {
    if (!found && sameTarget(it, target)) found = it;
  });
  return found;
}

/** Display title: the custom title, else a name derived from the target. */
export function bookmarkTitle(item: BookmarkItem, noteTitle?: string): string {
  if (item.title) return item.title;
  const base = (p?: string) => noteTitle ?? (p ?? '').split('/').pop()!.replace(/\.md$/i, '');
  switch (item.type) {
    case 'file': return item.subpath ? `${base(item.path)} ${item.subpath.startsWith('#^') ? '^' : '>'} ${item.subpath.replace(/^#\^?/, '').replace(/#/g, ' > ')}` : base(item.path);
    case 'folder': return item.path || 'Vault root';
    case 'search': return item.query ?? '';
    case 'url': return (item.url ?? '').replace(/^https?:\/\//, '');
    case 'graph': return 'Graph view';
    default: return 'Group';
  }
}

/** Rewrites paths after a rename so bookmarks survive moves. Folder renames update contained paths. */
export function renamePaths(items: BookmarkItem[], from: string, to: string): BookmarkItem[] {
  const next = clone(items);
  walk(next, (it) => {
    if (!it.path) return;
    if (it.path === from) it.path = to;
    else if (it.path.startsWith(`${from}/`)) it.path = to + it.path.slice(from.length);
  });
  return next;
}
