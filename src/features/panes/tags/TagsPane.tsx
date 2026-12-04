import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { VirtualList } from '@/ui/primitives/VirtualList';
import { copyToClipboard, EmptyState, FilterBox, isMod, useMetadataVersion } from '../shared/common';
import { deleteTagInVault, mergeTagInVault, nestTagInVault, newNoteWithTag, renameTagInVault, searchTag } from './tagActions';
import { buildTagTree, flatTags, isJunkTag, visibleRows, type TagNode, type TagRow, type TagSort } from './tagLogic';

interface SavedTags {
  sort: TagSort;
  flat: boolean;
  expanded: string[];
  showJunk: boolean;
}

const SORT_LABELS: Record<TagSort, string> = {
  'name-asc': 'Name (A to Z)',
  'name-desc': 'Name (Z to A)',
  'count-desc': 'Frequency (high to low)',
  'count-asc': 'Frequency (low to high)',
};

export function TagsPane(props: { app: App }) {
  const app = props.app;
  const saved = app.settings.data<Partial<SavedTags>>('tags-pane', {});
  const version = useMetadataVersion(app);
  // Most-used tags first: alphabetical order puts template placeholders and color codes on top.
  const [sort, setSort] = createSignal<TagSort>(saved.sort ?? 'count-desc');
  const [showJunk, setShowJunk] = createSignal(saved.showJunk ?? false);
  const [flat, setFlat] = createSignal(saved.flat ?? false);
  const [expanded, setExpanded] = createSignal(new Set(saved.expanded ?? []), { equals: false });
  const [filter, setFilter] = createSignal('');
  const [selected, setSelected] = createSignal<string | null>(null);

  const persist = () => app.settings.setData('tags-pane', { sort: sort(), flat: flat(), expanded: [...expanded()], showJunk: showJunk() } satisfies SavedTags);
  onCleanup(persist);

  const allCounts = createMemo(() => (version(), app.metadata.tagCounts()));
  const junk = createMemo(() => {
    let n = 0;
    for (const t of allCounts().keys()) if (isJunkTag(t)) n++;
    return n;
  });
  const counts = createMemo<ReadonlyMap<string, number>>(() => {
    if (showJunk() || !junk()) return allCounts();
    return new Map([...allCounts()].filter(([t]) => !isJunkTag(t)));
  });
  const roots = createMemo(() => (flat() ? flatTags(counts(), sort()) : buildTagTree(counts(), sort())));
  const rows = createMemo(() => visibleRows(roots(), expanded(), filter()));

  const toggle = (full: string) => {
    setExpanded((s) => {
      s.has(full) ? s.delete(full) : s.add(full);
      return s;
    });
    persist();
  };
  const allParents = (): string[] => {
    const out: string[] = [];
    const walk = (list: TagNode[]) => list.forEach((n) => n.children.length && (out.push(n.full), walk(n.children)));
    walk(roots());
    return out;
  };
  const anyExpanded = () => expanded().size > 0;

  const rowMenu = (node: TagNode, at: MouseEvent | { x: number; y: number }) =>
    app.ui.menu(
      [
        { label: 'Search for tag', icon: 'search', onClick: () => searchTag(app, node.full) },
        { label: 'Add to current search', icon: 'plus', onClick: () => searchTag(app, node.full, true) },
        { label: 'New note with this tag', icon: 'file-plus', onClick: () => void newNoteWithTag(app, node.full) },
        { type: 'separator' },
        { label: 'Rename...', icon: 'pencil', onClick: () => void renameTagInVault(app, node.full) },
        { label: 'Merge into...', icon: 'tags', onClick: () => void mergeTagInVault(app, node.full) },
        { label: 'Convert to nested...', icon: 'folder-tree', onClick: () => void nestTagInVault(app, node.full) },
        { label: 'Copy', icon: 'clipboard', onClick: () => void copyToClipboard(app, node.full, 'Tag copied') },
        { type: 'separator' },
        { label: 'Delete from all notes...', icon: 'trash-2', danger: true, onClick: () => void deleteTagInVault(app, node.full) },
      ],
      at,
    );

  const sortMenu = (e: MouseEvent) =>
    app.ui.menu(
      (Object.keys(SORT_LABELS) as TagSort[]).map((s) => ({ label: SORT_LABELS[s], checked: sort() === s, onClick: () => (setSort(s), persist()) })),
      e,
    );

  const [dragging, setDragging] = createSignal<string | null>(null);
  const [dropTarget, setDropTarget] = createSignal<string | null>(null);
  const canDrop = (from: string | null, to: string) => !!from && from !== to && !to.startsWith(from + '/');
  /** Dropping one tag on another asks whether to nest it there or merge it in; the preview dialog confirms. */
  const onDrop = (to: TagNode, e: DragEvent) => {
    const from = dragging();
    setDragging(null);
    setDropTarget(null);
    if (!from || !canDrop(from, to.full)) return;
    e.preventDefault();
    const name = from.slice(1);
    const leaf = name.split('/').pop();
    app.ui.menu(
      [
        { label: `Move #${name} under #${to.full.slice(1)} (#${to.full.slice(1)}/${leaf})`, icon: 'folder-tree', onClick: () => void nestTagInVault(app, from, to.full) },
        { label: `Merge #${name} into #${to.full.slice(1)}`, icon: 'tags', onClick: () => void mergeTagInVault(app, from, to.full) },
      ],
      e,
    );
  };

  function onKey(e: KeyboardEvent): void {
    const rs = rows();
    const idx = rs.findIndex((r) => r.node.full === selected());
    const move = (i: number) => setSelected(rs[Math.max(0, Math.min(rs.length - 1, i))]?.node.full ?? null);
    const r = rs[idx];
    if (e.key === 'ArrowDown') (e.preventDefault(), move(idx + 1));
    else if (e.key === 'ArrowUp') (e.preventDefault(), move(idx < 0 ? 0 : idx - 1));
    else if (e.key === 'ArrowRight' && r?.hasChildren && !r.expanded) (e.preventDefault(), toggle(r.node.full));
    else if (e.key === 'ArrowLeft' && r?.hasChildren && r.expanded) (e.preventDefault(), toggle(r.node.full));
    else if (e.key === 'Enter' && r) (e.preventDefault(), searchTag(app, r.node.full, isMod(e)));
    else if (e.key === 'F2' && r) (e.preventDefault(), void renameTagInVault(app, r.node.full));
  }

  return (
    <div class="tg">
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">{counts().size.toLocaleString()} {counts().size === 1 ? 'tag' : 'tags'}</span>
        <span class="ps-toolbar-fill" />
        <IconButton
          icon={flat() ? 'list' : 'list-tree'}
          label={flat() ? 'Show nested tags' : 'Show flat list'}
          active={flat()}
          onClick={() => (setFlat(!flat()), persist())}
        />
        <Show when={!flat()}>
          <IconButton
            icon={anyExpanded() ? 'chevrons-down-up' : 'chevrons-up-down'}
            label={anyExpanded() ? 'Collapse all' : 'Expand all'}
            onClick={() => {
              setExpanded(new Set(anyExpanded() ? [] : allParents()));
              persist();
            }}
          />
        </Show>
        <IconButton icon="arrow-up-down" label="Sort order" onClick={sortMenu} />
      </div>
      <FilterBox value={filter()} onInput={setFilter} placeholder="Filter tags" />
      <Show
        when={rows().length > 0}
        fallback={
          <EmptyState icon="tags" title={counts().size ? 'No tags match' : allCounts().size ? 'Only numbers and color codes' : 'No tags yet'}>
            {counts().size ? 'Try a different filter.' : allCounts().size ? 'Use Show below to list them.' : 'Add #tags to the text of a note, or a tags list to its properties, and they appear here.'}
          </EmptyState>
        }
      >
        <VirtualList<TagRow>
          items={rows()}
          rowHeight={app.workspace.isMobile() ? 40 : 26}
          class="tg-list"
          padding={2}
          tabIndex={0}
          role="tree"
          aria-label="Tags"
          onKeyDown={onKey}
        >
          {(row) => {
            const n = row.node;
            const menu = (at: MouseEvent | { x: number; y: number }) => (setSelected(n.full), rowMenu(n, at));
            return (
              <div
                class="tg-row"
                classList={{ 'is-selected': selected() === n.full, 'is-drop-target': dropTarget() === n.full }}
                draggable={!app.workspace.isMobile()}
                onDragStart={(e) => {
                  setDragging(n.full);
                  e.dataTransfer?.setData('text/plain', n.full);
                  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => (setDragging(null), setDropTarget(null))}
                onDragOver={(e) => {
                  if (!canDrop(dragging(), n.full)) return;
                  e.preventDefault();
                  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                  setDropTarget(n.full);
                }}
                onDragLeave={() => dropTarget() === n.full && setDropTarget(null)}
                onDrop={(e) => onDrop(n, e)}
                role="treeitem"
                aria-expanded={row.hasChildren ? row.expanded : undefined}
                style={{ '--depth': row.depth }}
                onClick={(e) => {
                  setSelected(n.full);
                  searchTag(app, n.full, isMod(e));
                }}
                onContextMenu={(e) => { e.preventDefault(); menu(e); }}
                {...longPress(menu)}
              >
                <span class="tg-indent" />
                <button
                  type="button"
                  class="tg-chevron"
                  tabIndex={-1}
                  aria-label={row.expanded ? 'Collapse' : 'Expand'}
                  style={{ visibility: row.hasChildren && !flat() ? 'visible' : 'hidden' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(n.full);
                  }}
                >
                  <Icon name="chevron-right" size={14} class={`ps-chevron${row.expanded ? ' is-open' : ''}`} />
                </button>
                <span class="tg-name">
                  <span class="tg-hash">#</span>
                  {flat() ? n.full.slice(1) : n.name}
                </span>
                <span class="ps-count">{n.count}</span>
                <button
                  type="button"
                  class="icon-btn tg-more"
                  aria-label={`Options for #${n.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    menu(e);
                  }}
                >
                  <Icon name="ellipsis" size={14} />
                </button>
              </div>
            );
          }}
        </VirtualList>
      </Show>
      <Show when={junk() > 0}>
        <div class="tg-note">
          {showJunk() ? 'Showing' : 'Hiding'} {junk().toLocaleString()} {junk() === 1 ? 'tag' : 'tags'} made of numbers or color codes.{' '}
          <button type="button" onClick={() => (setShowJunk(!showJunk()), persist())}>{showJunk() ? 'Hide' : 'Show'}</button>
        </div>
      </Show>
    </div>
  );
}
