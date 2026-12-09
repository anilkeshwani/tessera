import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import type { LibraryEntry, LibraryPalette } from '../protocol';
import type { DiagramSession } from '../session';
import { DgIcon } from './icons';

const RECENT_KEY = 'diagrams:recent-shapes';
const FAVORITE_KEY = 'diagrams:favorite-shapes';
const OPEN_KEY = 'diagrams:open-palettes';
const PREVIEW = 40;

/** Palettes shown first; the rest follow in the engine's order under "More libraries". */
const CORE = ['general', 'misc', 'advanced', 'basic', 'arrows2', 'flowchart', 'uml', 'er', 'bpmn', 'mockups', 'aws4', 'azure2', 'gcp2', 'network', 'cisco19', 'kubernetes'];

/** Category icons for the library headings: the core palettes by id, the rest by subject. */
const CATEGORY_ICON: Record<string, string> = {
  general: 'catGeneral', misc: 'catMisc', advanced: 'catAdvanced', basic: 'catBasic', arrows2: 'catArrows', flowchart: 'catFlow',
  uml: 'catUml', er: 'catEr', bpmn: 'catBpmn', mockups: 'catMockup', aws4: 'catCloud', azure2: 'catCloud', gcp2: 'catCloud',
  network: 'catNetwork', cisco19: 'catNetwork', kubernetes: 'catContainers',
};
const SUBJECT_ICON: [RegExp, string][] = [
  [/kube|docker|container/i, 'catContainers'],
  [/aws|azure|gcp|google|ibm|alibaba|openstack|salesforce|cloud|veeam|citrix|vvd|webicons/i, 'catCloud'],
  [/network|cisco|rack|arista|dell|hp|eip|signal|threat|cabinet|fluid/i, 'catNetwork'],
  [/mockup|android|ios|bootstrap|sitemap|ui|material|gmdl/i, 'catMockup'],
  [/electrical|pid|circuit/i, 'catElectric'],
  [/floor|plan/i, 'catPlan'],
  [/uml|sysml|c4|class/i, 'catUml'],
  [/bpmn|lean|archimate|value|business|process/i, 'catBpmn'],
  [/^er$|entity|table/i, 'catEr'],
  [/info|chart|graph/i, 'catChart'],
  [/atlassian|office|people|user/i, 'catPeople'],
  [/arrow/i, 'catArrows'],
  [/flow/i, 'catFlow'],
];
const categoryIcon = (id: string) => CATEGORY_ICON[id] ?? SUBJECT_ICON.find(([re]) => re.test(id))?.[1] ?? 'catApp';

function readList(app: App, key: string): LibraryEntry[] {
  const v = app.settings.data<unknown>(key, []);
  return Array.isArray(v) ? (v as LibraryEntry[]) : [];
}

/** Shared caches across tabs: palettes and previews come from the engine once per session of the app. */
const previewCache = new Map<string, string>();
let paletteCache: Promise<LibraryPalette[]> | null = null;

/**
 * The shape library: search across every stock palette, recent and favorite shapes, then
 * categories that render their previews when opened. Click inserts at the center of the view;
 * dragging drops the shape where the pointer is released over the canvas.
 */
export function Library(props: { app: App; session: DiagramSession; onClose: () => void }) {
  const s = props.session;
  const [query, setQuery] = createSignal('');
  const [recent, setRecent] = createSignal<LibraryEntry[]>(readList(props.app, RECENT_KEY));
  const [favorites, setFavorites] = createSignal<LibraryEntry[]>(readList(props.app, FAVORITE_KEY));
  const [openIds, setOpenIds] = createSignal<string[]>(props.app.settings.data<string[]>(OPEN_KEY, ['general', 'flowchart']));
  const [showAll, setShowAll] = createSignal(false);
  const [palettes] = createResource(() => (paletteCache ??= s.engine.call('library')));
  const ordered = createMemo(() => {
    const list = palettes() ?? [];
    const byId = new Map(list.map((p) => [p.id, p]));
    const core = CORE.map((id) => byId.get(id)).filter((p): p is LibraryPalette => !!p);
    const rest = list.filter((p) => !CORE.includes(p.id));
    return { core, rest };
  });
  const [results, setResults] = createSignal<LibraryEntry[]>([]);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(on(query, (q) => {
    clearTimeout(searchTimer);
    if (!q.trim()) return setResults([]);
    searchTimer = setTimeout(() => void s.engine.call('librarySearch', q, 120).then(setResults, () => setResults([])), 60);
  }));
  onCleanup(() => clearTimeout(searchTimer));

  const remember = (e: LibraryEntry) => {
    const next = [e, ...recent().filter((r) => r.id !== e.id)].slice(0, 16);
    setRecent(next);
    props.app.settings.setData(RECENT_KEY, next);
  };
  const toggleFavorite = (e: LibraryEntry) => {
    const has = favorites().some((f) => f.id === e.id);
    const next = has ? favorites().filter((f) => f.id !== e.id) : [...favorites(), e];
    setFavorites(next);
    props.app.settings.setData(FAVORITE_KEY, next);
  };
  const insert = (e: LibraryEntry, at?: { x: number; y: number }) => {
    remember(e);
    void s.engine.call('insert', e, at ?? null).then(() => s.engine.focus());
  };
  const togglePalette = (id: string) => {
    const next = openIds().includes(id) ? openIds().filter((x) => x !== id) : [...openIds(), id];
    setOpenIds(next);
    props.app.settings.setData(OPEN_KEY, next);
  };

  return (
    <aside class="dg-panel dg-library dg-float" aria-label="Shape library">
      <div class="dg-panel-head">
        <div class="dg-search">
          <DgIcon name="find" size={15} />
          <input
            type="search"
            placeholder="Search shapes"
            aria-label="Search shapes"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                if (query()) setQuery('');
                else props.onClose();
                e.stopPropagation();
              } else if (e.key === 'Enter' && results()[0]) insert(results()[0]);
            }}
            ref={(el) => queueMicrotask(() => el.focus())}
          />
        </div>
        <button type="button" class="dg-icon-btn" aria-label="Close library" onClick={() => props.onClose()}>
          <DgIcon name="close" size={16} />
        </button>
      </div>
      <div class="dg-panel-body">
        <Show
          when={!query().trim()}
          fallback={
            <Show when={results().length} fallback={<p class="dg-hint">No shapes match "{query()}".</p>}>
              <ShapeGrid session={s} entries={results()} onInsert={insert} favorites={favorites()} onFavorite={toggleFavorite} />
            </Show>
          }
        >
          <Show when={favorites().length}>
            <Section title="Favorites" icon="starFilled" open>
              <ShapeGrid session={s} entries={favorites()} onInsert={insert} favorites={favorites()} onFavorite={toggleFavorite} />
            </Section>
          </Show>
          <Show when={recent().length}>
            <Section title="Recent" icon="clock" open>
              <ShapeGrid session={s} entries={recent().slice(0, 8)} onInsert={insert} favorites={favorites()} onFavorite={toggleFavorite} />
            </Section>
          </Show>
          <Show when={palettes.loading}>
            <p class="dg-hint">Loading shapes</p>
          </Show>
          <For each={ordered().core}>
            {(p) => <PaletteSection session={s} palette={p} open={openIds().includes(p.id)} onToggle={() => togglePalette(p.id)} onInsert={insert} favorites={favorites()} onFavorite={toggleFavorite} />}
          </For>
          <Show when={ordered().rest.length}>
            <button type="button" class="dg-more" aria-expanded={showAll()} onClick={() => setShowAll(!showAll())}>
              <DgIcon name={showAll() ? 'chevronDown' : 'chevronRight'} size={14} />
              More libraries ({ordered().rest.length})
            </button>
            <Show when={showAll()}>
              <For each={ordered().rest}>
                {(p) => <PaletteSection session={s} palette={p} open={openIds().includes(p.id)} onToggle={() => togglePalette(p.id)} onInsert={insert} favorites={favorites()} onFavorite={toggleFavorite} />}
              </For>
            </Show>
          </Show>
        </Show>
      </div>
    </aside>
  );
}

function Section(props: { title: string; icon: string; open: boolean; onToggle?: () => void; children: unknown }) {
  return (
    <section class="dg-lib-section">
      <button type="button" class="dg-lib-head" aria-expanded={props.open} onClick={() => props.onToggle?.()}>
        <span class="dg-lib-cat"><DgIcon name={props.icon} size={14} /></span>
        <span class="dg-lib-title">{props.title}</span>
        <Show when={props.onToggle}>
          <DgIcon name={props.open ? 'chevronDown' : 'chevronRight'} size={14} class="dg-lib-chev" />
        </Show>
      </button>
      <Show when={props.open}>{props.children as never}</Show>
    </section>
  );
}

function PaletteSection(props: {
  session: DiagramSession; palette: LibraryPalette; open: boolean; onToggle: () => void;
  onInsert: (e: LibraryEntry, at?: { x: number; y: number }) => void; favorites: LibraryEntry[]; onFavorite: (e: LibraryEntry) => void;
}) {
  const [entries] = createResource(() => props.open && props.palette.id, (id) => props.session.engine.call('libraryEntries', id));
  return (
    <Section title={props.palette.title} icon={categoryIcon(props.palette.id)} open={props.open} onToggle={props.onToggle}>
      <Show when={entries()} fallback={<p class="dg-hint">Loading</p>}>
        {(list) => <ShapeGrid session={props.session} entries={list()} onInsert={props.onInsert} favorites={props.favorites} onFavorite={props.onFavorite} />}
      </Show>
    </Section>
  );
}

function ShapeGrid(props: {
  session: DiagramSession; entries: LibraryEntry[]; onInsert: (e: LibraryEntry, at?: { x: number; y: number }) => void;
  favorites: LibraryEntry[]; onFavorite: (e: LibraryEntry) => void;
}) {
  const [tick, setTick] = createSignal(0);
  // Previews render in the frame in one batch per grid, then come back as SVG markup.
  const dark = () => document.body.classList.contains('theme-dark');
  const key = (e: LibraryEntry) => `${dark() ? 'd' : 'l'}:${e.id}`;
  createEffect(on(() => props.entries, (list) => {
    const missing = list.filter((e) => !previewCache.has(key(e)));
    if (!missing.length) return;
    void props.session.engine.call('preview', missing, PREVIEW, dark()).then((svgs) => {
      missing.forEach((e, i) => previewCache.set(key(e), svgToUrl(svgs[i])));
      setTick((t) => t + 1);
    }, () => {});
  }));
  const isFav = (e: LibraryEntry) => props.favorites.some((f) => f.id === e.id);
  return (
    <div class="dg-shape-grid" role="list">
      <For each={props.entries}>
        {(e) => (
          <button
            type="button"
            role="listitem"
            class="dg-shape"
            aria-label={e.title || 'Shape'}
            data-tip={e.title || undefined}
            draggable={true}
            onClick={() => props.onInsert(e)}
            onContextMenu={(ev) => {
              ev.preventDefault();
              props.onFavorite(e);
            }}
            onDragStart={(ev) => {
              ev.dataTransfer?.setData('application/x-tessera-diagram-shape', JSON.stringify(e));
              ev.dataTransfer!.effectAllowed = 'copy';
            }}
          >
            {(() => {
              tick();
              const url = previewCache.get(key(e));
              return url ? <img src={url} alt="" draggable={false} /> : <span class="dg-shape-ph" />;
            })()}
            <Show when={isFav(e)}>
              <span class="dg-shape-fav"><DgIcon name="starFilled" size={10} /></span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}

/** Previews are untrusted markup from the engine; an image element never runs anything inside it. */
function svgToUrl(svg: string | undefined): string {
  if (!svg) return '';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
