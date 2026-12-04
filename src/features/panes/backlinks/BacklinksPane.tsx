import { createEffect, createMemo, createSignal, on, onCleanup, Show } from 'solid-js';
import type { App } from '@/core/app';
import { Icon } from '@/ui/Icon';
import { Button, IconButton } from '@/ui/primitives/controls';
import { createTextCache, debounce, EmptyState, FileLabel, FilterBox, SectionHeader, Skeleton, useMetadataVersion, type TextCache } from '../shared/common';
import { wsOf } from '@/ui/shell/leafMenu';
import { arrangeBacklinks, BACKLINK_SORTS, LinkedMentions, ContextLine, type BacklinkSort } from './LinkedMentions';
import { VirtualList } from '@/ui/primitives';
import { findUnlinkedMentions, flattenUnlinked, linkMentions, unlinkedRowHeight, type UnlinkedFile, type UnlinkedRow } from './unlinked';
import './mentionsList.css';
import { stem } from '@/core/path';
import type { Backlink } from '@/core/metadata/types';
import { countTypes, TypeFilter } from '../shared/linkTypes';

/** Backlinks narrowed to the links of one type. */
function ofType(list: Backlink[], type: string | null): Backlink[] {
  if (type === null) return list;
  const out: Backlink[] = [];
  for (const b of list) {
    const refs = b.refs.filter((r) => r.type === type);
    if (refs.length) out.push(refs.length === b.refs.length ? b : { source: b.source, refs });
  }
  return out;
}

export function BacklinksPane(props: { app: App }) {
  const app = props.app;
  const texts = createTextCache(app);
  onCleanup(() => texts.dispose());
  const version = useMetadataVersion(app);

  const [sort, setSort] = createSignal<BacklinkSort>('name-asc');
  const [filter, setFilter] = createSignal('');
  const [collapseAll, setCollapseAll] = createSignal(false);
  const [more, setMore] = createSignal(false);
  const [linkedOpen, setLinkedOpen] = createSignal(true);
  const [unlinkedOpen, setUnlinkedOpen] = createSignal(false);

  const active = () => app.workspace.contextFile();
  const backlinks = createMemo(() => {
    version();
    const p = active();
    return p ? app.metadata.backlinks(p) : [];
  });
  const [typeFilter, setTypeFilter] = createSignal<string | null>(null);
  const types = createMemo(() => countTypes(backlinks().flatMap((b) => b.refs.map((r) => r.type))));
  // A type picked for another note does not apply when this note has no links of it.
  const activeType = () => {
    const t = typeFilter();
    return t !== null && types().some((x) => x.name === t) ? t : null;
  };
  const shown = createMemo(() => arrangeBacklinks(app, ofType(backlinks(), activeType()), sort(), filter()));
  const linkCount = createMemo(() => backlinks().reduce((n, b) => n + b.refs.length, 0));
  const [indexing] = wsOf(app).indexProgress;

  const sortMenu = (e: MouseEvent) =>
    app.ui.menu(BACKLINK_SORTS.map((s) => ({ label: s.label, checked: sort() === s.value, onClick: () => setSort(s.value) })), e);

  return (
    <div class="bl">
      <div class="ps-toolbar">
        <span class="ps-toolbar-title">
          <Show when={active() && !indexing()}>
            {backlinks().length.toLocaleString()} {backlinks().length === 1 ? 'note' : 'notes'}, {linkCount().toLocaleString()} {linkCount() === 1 ? 'link' : 'links'}
          </Show>
          <Show when={indexing()}>Indexing...</Show>
        </span>
        <span class="ps-toolbar-fill" />
        <IconButton icon="chevrons-down-up" label="Collapse results" active={collapseAll()} onClick={() => setCollapseAll(!collapseAll())} />
        <IconButton icon="align-left" label="Show more context" active={more()} onClick={() => setMore(!more())} />
        <IconButton icon="arrow-up-down" label="Sort order" onClick={sortMenu} />
      </div>
      <FilterBox value={filter()} onInput={setFilter} placeholder="Filter backlinks" />
      <TypeFilter types={types()} value={activeType()} onChange={setTypeFilter} />
      <Show when={active()} fallback={<EmptyState icon="link" title="No note open">Open a note to see which notes link to it.</EmptyState>}>
        {(path) => (
          <div class="ps-scroll">
            <SectionHeader title="Linked mentions" count={backlinks().length} open={linkedOpen()} onToggle={() => setLinkedOpen(!linkedOpen())} />
            <Show when={linkedOpen()}>
              <Show
                when={shown().length > 0}
                fallback={
                  <div class="ps-note">{backlinks().length ? 'No backlinks match the filter.' : 'No backlinks found. Link to this note from another note with [[' + stem(path()) + ']].'}</div>
                }
              >
                <LinkedMentions app={app} texts={texts} backlinks={shown()} collapseAll={collapseAll()} more={more()} />
              </Show>
            </Show>
            <UnlinkedMentions app={app} texts={texts} path={path()} open={unlinkedOpen()} onToggle={() => setUnlinkedOpen(!unlinkedOpen())} filter={filter()} more={more()} indexing={!!indexing()} />
          </div>
        )}
      </Show>
    </div>
  );
}

function UnlinkedMentions(props: { app: App; texts: TextCache; path: string; open: boolean; onToggle: () => void; filter: string; more: boolean; indexing: boolean }) {
  const app = props.app;
  const version = useMetadataVersion(app, 1500);
  const [files, setFiles] = createSignal<UnlinkedFile[] | null>(null);
  const [loading, setLoading] = createSignal(false);
  let seq = 0;

  async function load(): Promise<void> {
    const my = ++seq;
    setLoading(true);
    try {
      const res = await findUnlinkedMentions(app, props.texts, props.path, () => my !== seq);
      if (my === seq) setFiles(res);
    } catch (err) {
      console.error('unlinked mentions failed', err);
      if (my === seq) setFiles([]);
    } finally {
      if (my === seq) setLoading(false);
    }
  }
  const reload = debounce(() => void load(), 200);
  onCleanup(() => {
    reload.cancel();
    seq++;
  });
  // The search runs when the section is open and the note or the index changed. The old list stays until the new one arrives.
  createEffect(on([() => props.open, () => props.path, version], ([open]) => open && reload(), { defer: false }));
  createEffect(on(() => props.path, () => setFiles(null), { defer: true }));

  const visible = createMemo(() => {
    const q = props.filter.trim().toLowerCase();
    const list = files() ?? [];
    return q ? list.filter((f) => f.path.toLowerCase().includes(q)) : list;
  });
  const total = () => (files() ? visible().length : undefined);

  async function link(f: UnlinkedFile, mentions: UnlinkedFile['mentions']): Promise<void> {
    try {
      const n = await linkMentions(app, f.path, props.path, mentions);
      if (!n) app.ui.notice('The text changed, so nothing was linked', { kind: 'error' });
      setFiles((cur) =>
        (cur ?? [])
          .map((x) => (x.path === f.path ? { ...x, mentions: x.mentions.filter((m) => !mentions.includes(m)) } : x))
          .filter((x) => x.mentions.length > 0),
      );
    } catch (err) {
      console.error('linking failed', err);
      app.ui.notice('Could not link the mention', { kind: 'error' });
    }
  }

  const cache = new WeakMap<object, UnlinkedRow>();
  const rows = createMemo(() => flattenUnlinked(visible(), cache));
  const mobile = () => app.workspace.isMobile();
  const heightOf = (row: UnlinkedRow) => unlinkedRowHeight(row, mobile(), props.more);
  const totalHeight = createMemo(() => {
    let n = 0;
    for (const r of rows()) n += heightOf(r);
    return n;
  });

  const FileRow = (p: { f: UnlinkedFile }) => (
    <div class="bl-file is-open bl-urow">
      <div class="bl-file-head">
        <div class="bl-file-toggle is-static">
          <FileLabel app={app} path={p.f.path} />
          <span class="ps-count">{p.f.mentions.length}</span>
        </div>
        <Show when={p.f.mentions.length > 1}>
          <Button variant="ghost" class="bl-link-all" onClick={() => void link(p.f, p.f.mentions)}>Link all</Button>
        </Show>
      </div>
    </div>
  );

  const MentionRow = (p: { f: UnlinkedFile; m: UnlinkedFile['mentions'][number]; last: boolean }) => (
    <div class="bl-ref bl-unlinked bl-urow" classList={{ 'is-last': p.last }}>
      <button type="button" class="bl-ref-main" onClick={() => void app.workspace.openFile(p.f.path, { state: { select: { from: p.m.start, to: p.m.end } } })}>
        <ContextLine texts={props.texts} path={p.f.path} start={p.m.start} end={p.m.end} line={p.m.line} fallback={p.m.matched} more={props.more} />
      </button>
      <Button class="bl-link-btn" onClick={() => void link(p.f, [p.m])}>Link</Button>
    </div>
  );

  return (
    <>
      <SectionHeader title="Unlinked mentions" count={total()} open={props.open} onToggle={props.onToggle}>
        <Show when={props.open}>
          <IconButton icon="refresh-cw" label="Refresh unlinked mentions" size={14} class={loading() ? 'is-spinning' : ''} onClick={() => void load()} />
        </Show>
      </SectionHeader>
      <Show when={props.open}>
        <Show
          when={files() !== null || !loading()}
          fallback={
            <>
              <Skeleton rows={3} />
              <div class="ps-skeleton-label">{props.indexing ? 'Waiting for the index' : 'Searching notes'}</div>
            </>
          }
        >
          <Show when={visible().length > 0} fallback={<div class="ps-note">{files() === null ? 'Searching…' : 'No unlinked mentions found.'}</div>}>
            <div class="bl-list bl-vlist-wrap bl-uvlist-wrap" style={{ height: `min(${totalHeight()}px, 70vh)` }} data-files={visible().length}>
              <VirtualList items={rows()} rowHeight={heightOf} class="bl-vlist bl-uvlist" overscan={6} aria-label="Unlinked mentions">
                {(row) => (row.kind === 'file' ? <FileRow f={row.f} /> : <MentionRow f={row.f} m={row.m} last={row.last} />)}
              </VirtualList>
            </div>
          </Show>
        </Show>
      </Show>
    </>
  );
}

/** Backlinks list for the editor to mount under a note ("Backlinks in document"). */
export function BacklinksInDocument(props: { app: App; path: string }) {
  const app = props.app;
  const texts = createTextCache(app);
  onCleanup(() => texts.dispose());
  const version = useMetadataVersion(app, 300);
  const [open, setOpen] = createSignal(true);
  const list = createMemo(() => {
    version();
    return arrangeBacklinks(app, app.metadata.backlinks(props.path), 'name-asc', '');
  });
  return (
    <section class="bl bl-in-doc" aria-label="Backlinks">
      <SectionHeader title="Backlinks" count={list().length} open={open()} onToggle={() => setOpen(!open())} />
      <Show when={open()}>
        <Show when={list().length} fallback={<div class="ps-note">No backlinks found.</div>}>
          <LinkedMentions app={app} texts={texts} backlinks={list()} />
        </Show>
      </Show>
    </section>
  );
}

/** Status bar entry: how many notes link to the active note. */
export function BacklinkStatus(props: { app: App }) {
  const app = props.app;
  const version = useMetadataVersion(app, 300);
  const [indexing] = wsOf(app).indexProgress;
  const count = createMemo(() => {
    version();
    const p = app.workspace.contextFile();
    if (!p) return null;
    const list = app.metadata.backlinks(p);
    let links = 0;
    for (const b of list) links += b.refs.length;
    return { notes: list.length, links };
  });
  return (
    <Show when={count() !== null}>
      <button
        type="button"
        class="bl-status"
        title={indexing() ? 'Waiting for the note index' : `${count()!.links} ${count()!.links === 1 ? 'link' : 'links'} from ${count()!.notes} ${count()!.notes === 1 ? 'note' : 'notes'}. Show backlinks`}
        onClick={() => app.workspace.revealPane('backlinks')}
      >
        <Icon name="link" size={12} />
        <Show when={!indexing()} fallback="Indexing...">
          {count()!.notes.toLocaleString()} linked {count()!.notes === 1 ? 'note' : 'notes'}
        </Show>
      </button>
    </Show>
  );
}
