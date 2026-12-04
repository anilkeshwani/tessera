import { createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { PATHS_MIME } from '@/ui/shell/Layout';
import { EmptyState, isMod, Skeleton } from '../shared/common';
import { iconForBookmark, openBookmark } from './open';
import type { BookmarkStore } from './store';
import { glazeOf } from '@/features/skin/panes/folderColorState';
import {
  addItem, bookmarkTitle, locate, moveItem, nudgeItem, removeItem, updateItem, visibleBookmarks, walk, type BookmarkItem, type DropWhere,
} from './tree';

const DRAG_MIME = 'application/x-tessera-bookmark';

export function BookmarksPane(props: { app: App; store: BookmarkStore }) {
  const app = props.app;
  const store = props.store;
  const saved = app.settings.data<{ collapsed?: string[] }>('bookmarks-pane', {});
  const [collapsed, setCollapsed] = createSignal(new Set(saved.collapsed ?? []), { equals: false });
  const [dragId, setDragId] = createSignal<string | null>(null);
  const [drop, setDrop] = createSignal<{ id: string; where: DropWhere } | null>(null);
  const persist = () => app.settings.setData('bookmarks-pane', { collapsed: [...collapsed()] });
  onCleanup(persist);

  const rows = createMemo(() => visibleBookmarks(store.items(), collapsed()));
  const groupIds = () => {
    const ids: string[] = [];
    walk(store.items(), (it) => it.type === 'group' && ids.push(it.id));
    return ids;
  };
  const countItems = () => {
    let n = 0;
    walk(store.items(), (it) => it.type !== 'group' && n++);
    return n;
  };
  const toggleGroup = (id: string) => {
    setCollapsed((s) => {
      s.has(id) ? s.delete(id) : s.add(id);
      return s;
    });
    persist();
  };

  async function newGroup(inside: string | null = null): Promise<void> {
    const title = await app.ui.prompt({ title: 'New group', placeholder: 'Group name', confirmLabel: 'Create' });
    if (!title?.trim()) return;
    store.update((l) => addItem(l, { type: 'group', title: title.trim(), items: [] }, inside));
  }

  async function rename(item: BookmarkItem): Promise<void> {
    const v = await app.ui.prompt({ title: 'Rename bookmark', value: bookmarkTitle(item), confirmLabel: 'Rename' });
    if (v === null) return;
    const t = v.trim();
    store.update((l) => updateItem(l, item.id, { title: t && t !== bookmarkTitle({ ...item, title: undefined }) ? t : undefined }));
  }

  async function remove(item: BookmarkItem): Promise<void> {
    if (item.type === 'group' && item.items?.length) {
      const ok = await app.ui.confirm({
        title: `Remove "${bookmarkTitle(item)}"?`,
        message: `This removes the group and the ${item.items.length} bookmarks in it.`,
        confirmLabel: 'Remove group',
        danger: true,
      });
      if (!ok) return;
    }
    store.update((l) => removeItem(l, item.id));
  }

  function moveToGroup(item: BookmarkItem): MenuItem[] {
    const out: MenuItem[] = [{ label: 'Top level', icon: 'bookmark', onClick: () => store.update((l) => moveToRoot(l, item.id)) }];
    walk(store.items(), (g, depth) => {
      if (g.type !== 'group' || g.id === item.id) return;
      // A group cannot move into its own subtree.
      if (item.type === 'group' && locate(item.items ?? [], g.id)) return;
      out.push({ label: `${'  '.repeat(depth)}${bookmarkTitle(g)}`, icon: 'folder-closed', onClick: () => store.update((l) => moveItem(l, item.id, g.id, 'inside')) });
    });
    return out;
  }

  function menu(item: BookmarkItem, at: MouseEvent | { x: number; y: number }): void {
    const isGroup = item.type === 'group';
    const items: MenuItem[] = [];
    if (!isGroup) {
      items.push({ label: 'Open', icon: 'arrow-right', onClick: () => openBookmark(app, item) });
      if (item.type === 'file' || item.type === 'graph') {
        items.push(
          { label: 'Open in new tab', icon: 'external-link', onClick: () => openBookmark(app, item, 'tab') },
          { label: 'Open to the right', icon: 'columns-2', onClick: () => openBookmark(app, item, 'split-right') },
        );
      }
      items.push({ type: 'separator' });
    } else {
      items.push({ label: 'New group inside', icon: 'folder-plus', onClick: () => void newGroup(item.id) }, { type: 'separator' });
    }
    items.push(
      { label: 'Rename...', icon: 'pencil', onClick: () => void rename(item) },
      { label: 'Move up', icon: 'arrow-up', onClick: () => store.update((l) => nudgeItem(l, item.id, -1)) },
      { label: 'Move down', icon: 'arrow-down', onClick: () => store.update((l) => nudgeItem(l, item.id, 1)) },
      { label: 'Move to group', icon: 'folder-input', submenu: moveToGroup(item) },
      { type: 'separator' },
      { label: isGroup ? 'Remove group' : 'Remove bookmark', icon: 'trash-2', danger: true, onClick: () => void remove(item) },
    );
    app.ui.menu(items, at);
  }

  function whereFor(e: DragEvent, el: HTMLElement, isGroup: boolean): DropWhere {
    const r = el.getBoundingClientRect();
    const f = (e.clientY - r.top) / r.height;
    if (isGroup) return f < 0.28 ? 'before' : f > 0.72 ? 'after' : 'inside';
    return f < 0.5 ? 'before' : 'after';
  }

  function onDrop(e: DragEvent, target: BookmarkItem | null, where: DropWhere): void {
    e.preventDefault();
    e.stopPropagation();
    const id = dragId();
    setDragId(null);
    setDrop(null);
    if (id) {
      store.update((l) => (target ? moveItem(l, id, target.id, where) : moveToRoot(l, id)));
      return;
    }
    const raw = e.dataTransfer?.getData(PATHS_MIME);
    if (!raw) return;
    try {
      const paths = JSON.parse(raw) as string[];
      store.update((l) => {
        let next = l;
        for (const p of paths) {
          const folder = app.vault.get(p)?.isFolder;
          const added = addItem(next, folder ? { type: 'folder', path: p } : { type: 'file', path: p });
          const created = added[added.length - 1];
          next = target ? moveItem(added, created.id, target.id, where) : added;
        }
        return next;
      });
    } catch {
      // Not a valid drag payload.
    }
  }

  const accepts = (e: DragEvent) => !!e.dataTransfer && (dragId() !== null || e.dataTransfer.types.includes(PATHS_MIME));

  return (
    <div class="bk">
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">
          <Show when={countItems() > 0}>{countItems().toLocaleString()} {countItems() === 1 ? 'bookmark' : 'bookmarks'}</Show>
        </span>
        <span class="ps-toolbar-fill" />
        <IconButton icon="folder-plus" label="New group" onClick={() => void newGroup()} />
        <Show when={app.workspace.activeFile()}>
          {(p) => (
            <IconButton
              icon="bookmark-plus"
              label="Bookmark current file"
              onClick={() => {
                const path = p();
                store.update((l) => addItem(l, { type: 'file', path }));
              }}
            />
          )}
        </Show>
        <IconButton
          icon={collapsed().size ? 'chevrons-up-down' : 'chevrons-down-up'}
          label={collapsed().size ? 'Expand all groups' : 'Collapse all groups'}
          disabled={!groupIds().length}
          onClick={() => {
            setCollapsed(new Set(collapsed().size ? [] : groupIds()));
            persist();
          }}
        />
      </div>
      <Show when={store.loaded()} fallback={<Skeleton rows={5} />}>
        <Show
          when={rows().length > 0}
          fallback={
            <div class="ps-scroll" onDragOver={(e) => accepts(e) && e.preventDefault()} onDrop={(e) => onDrop(e, null, 'after')}>
              <EmptyState icon="bookmark" title="No bookmarks">
                Bookmark notes, folders, searches and headings to reach them in one click. Use the menu of a file, or the command "Bookmark current file". Drag files here to add them.
              </EmptyState>
            </div>
          }
        >
          <div
            class="ps-scroll bk-list"
            role="tree"
            aria-label="Bookmarks"
            onDragOver={(e) => accepts(e) && (e.preventDefault(), e.target === e.currentTarget && setDrop(null))}
            onDrop={(e) => onDrop(e, null, 'after')}
          >
            <For each={rows()}>
              {(row) => {
                const item = row.item;
                const isGroup = item.type === 'group';
                const isOpen = () => !collapsed().has(item.id);
                const target = () => drop();
                return (
                  <div
                    class="bk-row"
                    classList={{
                      'is-group': isGroup,
                      'is-dragging': dragId() === item.id,
                      'drop-before': target()?.id === item.id && target()?.where === 'before',
                      'drop-after': target()?.id === item.id && target()?.where === 'after',
                      'drop-inside': target()?.id === item.id && target()?.where === 'inside',
                    }}
                    role="treeitem"
                    aria-expanded={isGroup ? isOpen() : undefined}
                    style={{ '--depth': row.depth }}
                    data-glaze={(item.type === 'file' && item.path && glazeOf(item.path)) || undefined}
                    draggable={!app.workspace.isMobile()}
                    onDragStart={(e) => {
                      setDragId(item.id);
                      e.dataTransfer?.setData(DRAG_MIME, item.id);
                      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragEnd={() => (setDragId(null), setDrop(null))}
                    onDragOver={(e) => {
                      if (!accepts(e) || dragId() === item.id) return;
                      e.preventDefault();
                      e.stopPropagation();
                      setDrop({ id: item.id, where: whereFor(e, e.currentTarget, isGroup) });
                    }}
                    onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDrop(null)}
                    onDrop={(e) => onDrop(e, item, drop()?.id === item.id ? drop()!.where : 'after')}
                    onClick={(e) => (isGroup ? toggleGroup(item.id) : openBookmark(app, item, isMod(e) ? 'tab' : 'current'))}
                    onContextMenu={(e) => { e.preventDefault(); menu(item, e); }}
                    {...longPress((p) => menu(item, p))}
                  >
                    <span class="bk-indent" />
                    <Show when={isGroup} fallback={<span class="bk-chevron" />}>
                      <span class="bk-chevron"><Icon name="chevron-right" size={14} class={`ps-chevron${isOpen() ? ' is-open' : ''}`} /></span>
                    </Show>
                    <Icon name={iconForBookmark(item, isOpen())} size={15} class="bk-icon" />
                    <span class="bk-title" title={item.path ?? item.url ?? item.query}>{bookmarkTitle(item, item.type === 'file' && item.path ? app.titles?.get()?.displayTitle(item.path) : undefined)}</span>
                    <Show when={isGroup}>
                      <span class="ps-count">{item.items?.length ?? 0}</span>
                    </Show>
                    <button type="button" class="icon-btn bk-more" aria-label="Bookmark options" onClick={(e) => { e.stopPropagation(); menu(item, e); }}>
                      <Icon name="ellipsis" size={14} />
                    </button>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  );
}

/** Moves an item to the end of the top level. */
function moveToRoot(items: BookmarkItem[], id: string): BookmarkItem[] {
  const loc = locate(items, id);
  if (!loc || loc.parentGroup === null) return items;
  const without = removeItem(items, id);
  return [...without, loc.item];
}
