import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { comparePaths, escapeKey, formatPath, getPath, parsePath } from '@/core/metadata/propertyPath';
import { DateText } from '@/editor/properties/DateField';
import type { PropertyType } from '@/core/metadata/types';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { VirtualList } from '@/ui/primitives/VirtualList';
import { copyToClipboard, EmptyState, FilterBox, useMetadataVersion } from '../shared/common';
import { changePropertyType, deletePropertyInVault, renamePropertyInVault } from './propertyBulk';
import { PROPERTY_TYPES, resolveType, TYPE_ICONS, TYPE_LABELS } from './typeLogic';
import { typesStore } from './typesStore';

type Sort = 'name-asc' | 'name-desc' | 'count-desc' | 'count-asc';
const SORTS: Record<Sort, string> = { 'name-asc': 'Name (A to Z)', 'name-desc': 'Name (Z to A)', 'count-desc': 'Frequency (high to low)', 'count-asc': 'Frequency (low to high)' };
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

interface Row {
  /** Top-level name or escaped dot path. */
  name: string;
  /** What the row shows: the last path segment when indented under its parent. */
  label: string;
  depth: number;
  /** The top-level property the row belongs to: its own name for a top-level row. */
  top: string;
  /** A nested mapping or list item: it has no type of its own. */
  group: boolean;
  /** A list item index, which cannot be renamed. */
  index: boolean;
  count: number;
  type: PropertyType;
}

export function AllPropertiesPane(props: { app: App }) {
  const app = props.app;
  const types = typesStore(app);
  const version = useMetadataVersion(app);
  const saved = app.settings.data<{ sort?: Sort }>('all-properties-pane', {});
  const [sort, setSort] = createSignal<Sort>(saved.sort ?? 'name-asc');
  const [filter, setFilter] = createSignal('');
  onCleanup(() => app.settings.setData('all-properties-pane', { sort: sort() }));

  const rows = createMemo<Row[]>(() => {
    version();
    const q = filter().trim().toLowerCase();
    const overrides = types.overrides();
    /** `segs` is the parsed path for a nested row and absent for a top-level one. */
    const row = (name: string, info: { count: number; type: PropertyType }, depth: number, segs?: string[], label = name): Row => ({
      name,
      label,
      depth,
      top: segs ? segs[0] : name,
      group: groups.has(segs ? name : formatPath([name])),
      index: !!segs && /^\d+$/.test(segs[segs.length - 1]),
      count: info.count,
      type: resolveType(name, undefined, overrides, info.type),
    });
    const paths = app.metadata.propertyPaths?.() ?? new Map<string, { count: number; type: PropertyType }>();
    const groups = new Set<string>();
    for (const path of paths.keys()) {
      const segs = parsePath(path);
      for (let i = 1; i < segs.length; i++) groups.add(formatPath(segs.slice(0, i)));
    }
    const top: Row[] = [];
    const flat: Row[] = [];
    // Nested paths sit under their top-level property, depth first. A filter lists matches flat.
    const nested = new Map<string, string[]>();
    for (const [path, info] of paths) {
      if (q) {
        if (path.toLowerCase().includes(q)) flat.push(row(path, info, 0, parsePath(path)));
        continue;
      }
      const head = parsePath(path)[0].toLowerCase();
      let list = nested.get(head);
      if (!list) nested.set(head, (list = []));
      list.push(path);
    }
    for (const [name, info] of app.metadata.propertyNames()) {
      if (q && !name.toLowerCase().includes(q)) continue;
      top.push(row(name, info, 0));
    }
    const s = sort();
    const order = (a: Row, b: Row) => {
      if (s === 'count-desc') return b.count - a.count || collator.compare(a.name, b.name);
      if (s === 'count-asc') return a.count - b.count || collator.compare(a.name, b.name);
      return s === 'name-desc' ? collator.compare(b.name, a.name) : collator.compare(a.name, b.name);
    };
    if (q) return [...top, ...flat].sort(order);
    const out: Row[] = [];
    for (const r of top.sort(order)) {
      out.push(r);
      for (const path of (nested.get(r.name.toLowerCase()) ?? []).sort(comparePaths)) {
        const segs = parsePath(path);
        out.push(row(path, paths.get(path)!, segs.length - 1, segs, segs[segs.length - 1]));
      }
    }
    return out;
  });

  const topCount = () => rows().filter((r) => r.top === r.name).length;
  const activeDates = createMemo(() => {
    version();
    const path = app.workspace.activeFile();
    return path ? app.metadata.getCache(path)?.frontmatter : undefined;
  });
  const search = (name: string) => window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: `[${name}]` } }));
  const searchAndReveal = (name: string) => (search(name), app.workspace.revealPane('search'));
  /** The property as a search term: a nested row searches its full dot path, so a click on "name" under "author" finds [author.name]. */
  const queryName = (row: Row) => (row.top === row.name ? escapeKey(row.name) : row.name);

  function menu(row: Row, at: MouseEvent | { x: number; y: number }): void {
    const lower = row.name.toLowerCase();
    // Bulk actions take dot paths, so a top-level name with a dot in it is escaped.
    const path = row.top === row.name ? escapeKey(row.name) : row.name;
    const items: MenuItem[] = [
      row.top === row.name
        ? { label: 'Search for property', icon: 'search', onClick: () => searchAndReveal(queryName(row)) }
        : { label: `Search for ${row.name}`, icon: 'search', onClick: () => searchAndReveal(queryName(row)) },
    ];
    if (!row.group)
      items.push({
        label: 'Change type',
        icon: 'shapes',
        submenu: PROPERTY_TYPES.filter((t) => (t !== 'tags' || lower === 'tags') && (t !== 'aliases' || lower === 'aliases')).map((t) => ({
          label: TYPE_LABELS[t],
          icon: TYPE_ICONS[t],
          checked: t === row.type,
          onClick: () => void changePropertyType(app, path, t),
        })),
      });
    if (!row.index) items.push({ label: 'Rename property...', icon: 'pencil', onClick: () => void renamePropertyInVault(app, path) });
    items.push(
      { label: 'Copy name', icon: 'clipboard', onClick: () => void copyToClipboard(app, row.name, 'Name copied') },
      { type: 'separator' },
      { label: 'Delete from all notes...', icon: 'trash-2', danger: true, onClick: () => void deletePropertyInVault(app, path) },
    );
    app.ui.menu(items, at);
  }

  const sortMenu = (e: MouseEvent) =>
    app.ui.menu((Object.keys(SORTS) as Sort[]).map((s) => ({ label: SORTS[s], checked: sort() === s, onClick: () => setSort(s) })), e);

  return (
    <div class="pr pr-all">
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">{topCount()} {topCount() === 1 ? 'property' : 'properties'}</span>
        <span class="ps-toolbar-fill" />
        <IconButton icon="arrow-up-down" label="Sort order" onClick={sortMenu} />
      </div>
      <FilterBox value={filter()} onInput={setFilter} placeholder="Filter properties" />
      <Show
        when={rows().length > 0}
        fallback={
          <EmptyState icon="list-checks" title={filter() ? 'No properties match' : 'No properties yet'}>
            {filter() ? 'Try a different filter.' : 'Add properties to the top of a note and every name used in the vault is listed here.'}
          </EmptyState>
        }
      >
        <VirtualList<Row> items={rows()} rowHeight={app.workspace.isMobile() ? 40 : 26} class="pr-all-list" padding={2} aria-label="All properties">
          {(row) => (
            <div
              class="pr-all-row"
              classList={{ 'is-nested': row.depth > 0 }}
              style={row.depth ? { '--pr-depth': row.depth } : undefined}
              title={row.depth ? row.name : undefined}
              role="button"
              tabIndex={0}
              onClick={() => searchAndReveal(queryName(row))}
              onKeyDown={(e) => e.key === 'Enter' && searchAndReveal(queryName(row))}
              onContextMenu={(e) => { e.preventDefault(); menu(row, e); }}
              {...longPress((p) => menu(row, p))}
            >
              <Icon name={row.group ? 'list-tree' : TYPE_ICONS[row.type]} size={15} class="pr-all-icon" />
              <span class="pr-all-name">{row.label}</span>
              <Show when={(row.type === 'date' || row.type === 'datetime') && getPath(activeDates(), row.name)}>{(value) =>
                <span class="pr-date-preview" aria-label={`${row.label} in active note`}><DateText app={app} value={value()} withTime={row.type === 'datetime'} /></span>
              }</Show>
              <span class="ps-count">{row.count}</span>
              <button type="button" class="icon-btn pr-all-more" aria-label={`Options for ${row.name}`} onClick={(e) => { e.stopPropagation(); menu(row, e); }}>
                <Icon name="ellipsis" size={14} />
              </button>
            </div>
          )}
        </VirtualList>
      </Show>
    </div>
  );
}


