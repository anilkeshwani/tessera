import { createMemo, createSignal, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { PropertyType } from '@/core/metadata/types';
import { Icon } from '@/ui/Icon';
import { IconButton } from '@/ui/primitives/controls';
import { longPress } from '@/ui/primitives/gestures';
import { VirtualList } from '@/ui/primitives/VirtualList';
import { copyToClipboard, EmptyState, FilterBox, useMetadataVersion } from '../shared/common';
import { PROPERTY_TYPES, renameFrontmatterKey, resolveType, TYPE_ICONS, TYPE_LABELS } from './typeLogic';
import { typesStore } from './typesStore';

type Sort = 'name-asc' | 'name-desc' | 'count-desc' | 'count-asc';
const SORTS: Record<Sort, string> = { 'name-asc': 'Name (A to Z)', 'name-desc': 'Name (Z to A)', 'count-desc': 'Frequency (high to low)', 'count-asc': 'Frequency (low to high)' };
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

interface Row {
  name: string;
  count: number;
  type: PropertyType;
}

/** Renames a property in every note that has it, after a confirmation with the note count. */
async function renameAcrossVault(app: App, from: string, types: ReturnType<typeof typesStore>): Promise<void> {
  const input = await app.ui.prompt({ title: `Rename property "${from}"`, value: from, confirmLabel: 'Rename' });
  const to = input?.trim();
  if (!to || to === from) return;
  const lower = from.toLowerCase();
  const files = app.vault.markdownFiles().filter((f) => {
    const fm = app.metadata.getCache(f.path)?.frontmatter;
    return !!fm && Object.keys(fm).some((k) => k.toLowerCase() === lower);
  });
  const ok = await app.ui.confirm({
    title: `Rename "${from}" to "${to}"?`,
    message: `${files.length === 1 ? '1 note' : `${files.length} notes`} will change. Notes that already have a property named "${to}" are skipped.`,
    confirmLabel: 'Rename property',
  });
  if (!ok) return;
  let changed = 0;
  for (const f of files) {
    try {
      await app.vault.process(f.path, (text) => {
        const r = renameFrontmatterKey(text, from, to);
        if (r.renamed) changed++;
        return r.text;
      });
    } catch (err) {
      console.error(`could not rename property in ${f.path}`, err);
    }
  }
  await types.renameType(from, to);
  app.ui.notice(`Renamed "${from}" in ${changed} ${changed === 1 ? 'note' : 'notes'}${changed < files.length ? `, ${files.length - changed} skipped` : ''}`);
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
    const list: Row[] = [];
    for (const [name, info] of app.metadata.propertyNames()) {
      if (q && !name.toLowerCase().includes(q)) continue;
      list.push({ name, count: info.count, type: resolveType(name, undefined, types.overrides(), info.type) });
    }
    const s = sort();
    return list.sort((a, b) => {
      if (s === 'count-desc') return b.count - a.count || collator.compare(a.name, b.name);
      if (s === 'count-asc') return a.count - b.count || collator.compare(a.name, b.name);
      return s === 'name-desc' ? collator.compare(b.name, a.name) : collator.compare(a.name, b.name);
    });
  });

  const search = (name: string) => window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: `[${name}]` } }));
  const searchAndReveal = (name: string) => (search(name), app.workspace.revealPane('search'));

  function menu(row: Row, at: MouseEvent | { x: number; y: number }): void {
    const lower = row.name.toLowerCase();
    app.ui.menu(
      [
        { label: 'Search for property', icon: 'search', onClick: () => searchAndReveal(row.name) },
        {
          label: 'Change type',
          icon: 'shapes',
          submenu: PROPERTY_TYPES.filter((t) => (t !== 'tags' || lower === 'tags') && (t !== 'aliases' || lower === 'aliases')).map((t) => ({
            label: TYPE_LABELS[t],
            icon: TYPE_ICONS[t],
            checked: t === row.type,
            onClick: () => void types.setType(row.name, t),
          })),
        },
        { label: 'Rename property...', icon: 'pencil', onClick: () => void renameAcrossVault(app, row.name, types) },
        { label: 'Copy name', icon: 'clipboard', onClick: () => void copyToClipboard(app, row.name, 'Name copied') },
      ],
      at,
    );
  }

  const sortMenu = (e: MouseEvent) =>
    app.ui.menu((Object.keys(SORTS) as Sort[]).map((s) => ({ label: SORTS[s], checked: sort() === s, onClick: () => setSort(s) })), e);

  return (
    <div class="pr pr-all">
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">{rows().length} {rows().length === 1 ? 'property' : 'properties'}</span>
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
        <VirtualList<Row> items={rows()} rowHeight={app.workspace.isMobile() ? 40 : 30} class="pr-all-list" padding={2} aria-label="All properties">
          {(row) => (
            <div
              class="pr-all-row"
              role="button"
              tabIndex={0}
              onClick={() => searchAndReveal(row.name)}
              onKeyDown={(e) => e.key === 'Enter' && searchAndReveal(row.name)}
              onContextMenu={(e) => { e.preventDefault(); menu(row, e); }}
              {...longPress((p) => menu(row, p))}
            >
              <Icon name={TYPE_ICONS[row.type]} size={15} class="pr-all-icon" />
              <span class="pr-all-name">{row.name}</span>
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


