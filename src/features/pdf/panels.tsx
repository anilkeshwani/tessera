import { createMemo, createResource, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { stem } from '@/core/path';
import { Icon } from '@/ui/Icon';
import { IconButton, VirtualList, type VirtualListHandle } from '@/ui/primitives';
import { parsePdfSubpath } from './links';
import { capScale } from './reader';
import { CSS_UNITS } from './reader';
import { COLORS, type AnnotationColor, type PdfAnnotation } from './sidecar';
import type { PdfController } from './controller';

const THUMB_W = 116;
const THUMB_CACHE = 80;

interface OutlineNode {
  title: string;
  dest: unknown;
  url?: string | null;
  items: OutlineNode[];
}

/** Thumbnails and the PDF's own table of contents. */
export function PagesPanel(props: { ctl: PdfController; tab: 'thumbs' | 'outline'; setTab: (t: null | 'thumbs' | 'outline') => void }) {
  const ctl = props.ctl;
  const [outline] = createResource(async () => ((await ctl.doc.getOutline()) ?? []) as unknown as OutlineNode[]);
  return (
    <aside class="pdf-side pdf-side-left" aria-label="Pages">
      <div class="pdf-side-tabs" role="tablist">
        <button type="button" role="tab" class="pdf-side-tab" aria-selected={props.tab === 'thumbs'} onClick={() => props.setTab('thumbs')}>
          Pages
        </button>
        <button type="button" role="tab" class="pdf-side-tab" aria-selected={props.tab === 'outline'} onClick={() => props.setTab('outline')}>
          Contents
        </button>
      </div>
      <Show when={props.tab === 'thumbs'} fallback={<OutlineList ctl={ctl} items={outline() ?? []} loading={outline.loading} />}>
        <Thumbnails ctl={ctl} />
      </Show>
    </aside>
  );
}

function Thumbnails(props: { ctl: PdfController }) {
  const ctl = props.ctl;
  const r = ctl.reader;
  const pages = Array.from({ length: r.numPages }, (_, i) => i);
  const aspect = () => (r.info[0] ? r.info[0].h / r.info[0].w : 1.3);
  const rowH = () => Math.round(THUMB_W * aspect()) + 34;
  const cache = new Map<number, HTMLCanvasElement>();
  let list: VirtualListHandle | undefined;
  onCleanup(() => {
    for (const c of cache.values()) c.width = c.height = 0;
    cache.clear();
  });
  const keep = (i: number, c: HTMLCanvasElement) => {
    cache.delete(i);
    cache.set(i, c);
    while (cache.size > THUMB_CACHE) {
      const [old, oc] = cache.entries().next().value!;
      if (oc.isConnected) break;
      oc.width = oc.height = 0;
      cache.delete(old);
    }
  };
  onMount(() => requestAnimationFrame(() => list?.scrollToIndex(ctl.page() - 1, 'center')));
  // Rotation and dark pages change every thumbnail; zoom changes none.
  const look = createMemo(() => {
    ctl.zoomTick();
    return `${ctl.pagesDark()}:${r.rotation}`;
  });
  return (
    <Show when={look()} keyed>
      {(_) => {
        for (const c of cache.values()) c.width = c.height = 0;
        cache.clear();
        return (
          <VirtualList items={pages} rowHeight={rowH()} class="pdf-thumbs" overscan={3} ref={(h) => (list = h)} aria-label="Page thumbnails">
            {(i) => <Thumb ctl={ctl} index={i} height={rowH() - 34} cache={cache} keep={keep} />}
          </VirtualList>
        );
      }}
    </Show>
  );
}

function Thumb(props: { ctl: PdfController; index: number; height: number; cache: Map<number, HTMLCanvasElement>; keep: (i: number, c: HTMLCanvasElement) => void }) {
  const ctl = props.ctl;
  let frame!: HTMLDivElement;
  let task: { cancel(): void } | null = null;
  onMount(() => {
    const cached = props.cache.get(props.index);
    if (cached) return void frame.append(cached);
    // A short delay skips the pages a fast scroll flies past.
    const timer = setTimeout(async () => {
      try {
        const page = await ctl.reader.page(props.index);
        const base = page.getViewport({ scale: 1, rotation: (page.rotate + ctl.reader.rotation) % 360 });
        const scale = capScale(base.width, base.height, (THUMB_W / base.width) * (window.devicePixelRatio || 1));
        const vp = page.getViewport({ scale, rotation: (page.rotate + ctl.reader.rotation) % 360 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(vp.width);
        canvas.height = Math.floor(vp.height);
        const t = page.render({ canvas, viewport: vp, ...(ctl.reader.tone.colors ? { pageColors: ctl.reader.tone.colors } : {}) });
        task = t;
        await t.promise;
        task = null;
        props.keep(props.index, canvas);
        if (frame.isConnected) frame.replaceChildren(canvas);
      } catch {
        // Cancelled or failed: the frame stays blank.
      }
    }, 60);
    onCleanup(() => clearTimeout(timer));
  });
  onCleanup(() => task?.cancel());
  const current = () => ctl.page() === props.index + 1;
  const count = createMemo(() => ctl.store.annotations().filter((a) => a.page === props.index + 1).length);
  return (
    <button type="button" class="pdf-thumb" classList={{ 'is-current': current() }} aria-current={current() ? 'page' : undefined} aria-label={`Page ${props.index + 1}`} onClick={() => ctl.navigate(props.index)}>
      <div ref={frame} class="pdf-thumb-frame" style={{ width: `${THUMB_W}px`, height: `${props.height}px` }} />
      <span class="pdf-thumb-label">
        {props.index + 1}
        <Show when={count()}>
          <span class="pdf-thumb-count" aria-label={`${count()} annotations`} />
        </Show>
      </span>
    </button>
  );
}

function OutlineList(props: { ctl: PdfController; items: OutlineNode[]; loading: boolean }) {
  return (
    <div class="pdf-outline">
      <Show when={!props.loading && !props.items.length}>
        <p class="pdf-side-empty">This PDF has no table of contents.</p>
      </Show>
      <OutlineItems ctl={props.ctl} items={props.items} depth={0} />
    </div>
  );
}

function OutlineItems(props: { ctl: PdfController; items: OutlineNode[]; depth: number }) {
  return (
    <ul class="pdf-outline-list" role={props.depth ? 'group' : 'tree'}>
      <For each={props.items}>
        {(item) => {
          const [open, setOpen] = createSignal(props.depth < 1);
          const go = async () => {
            const d = await props.ctl.reader.resolveDest(item.dest);
            if (d) props.ctl.navigate(d.page, d.top);
          };
          return (
            <li role="treeitem" aria-expanded={item.items.length ? open() : undefined}>
              <div class="pdf-outline-row" style={{ 'padding-left': `${8 + props.depth * 14}px` }}>
                <Show when={item.items.length} fallback={<span class="pdf-outline-twisty" />}>
                  <button type="button" class="pdf-outline-twisty" aria-label={open() ? 'Collapse' : 'Expand'} onClick={() => setOpen(!open())}>
                    <Icon name={open() ? 'chevron-down' : 'chevron-right'} size={12} />
                  </button>
                </Show>
                <button type="button" class="pdf-outline-title" onClick={() => void go()}>
                  {item.title}
                </button>
              </div>
              <Show when={open() && item.items.length}>
                <OutlineItems ctl={props.ctl} items={item.items} depth={props.depth + 1} />
              </Show>
            </li>
          );
        }}
      </For>
    </ul>
  );
}

const typeIcon = (a: PdfAnnotation) => (a.type === 'underline' ? 'underline' : a.type === 'strike' ? 'strikethrough' : a.type === 'area' ? 'square' : 'highlighter');

/** The tab's annotations, the annotations already in the file, and the notes that link here. */
export function AnnotationsPanel(props: { ctl: PdfController; tab: 'annotations' | 'backlinks'; setTab: (t: null | 'annotations' | 'backlinks') => void }) {
  const ctl = props.ctl;
  const app = ctl.app;
  const [filter, setFilter] = createSignal<Set<AnnotationColor>>(new Set());
  const all = () => ctl.store.annotations();
  const usedColors = createMemo(() => COLORS.filter((c) => all().some((a) => a.color === c)));
  const shown = createMemo(() => (filter().size ? all().filter((a) => filter().has(a.color)) : all()));
  const groups = createMemo(() => {
    const out: { page: number; items: PdfAnnotation[] }[] = [];
    for (const a of shown()) {
      const last = out[out.length - 1];
      if (last && last.page === a.page) last.items.push(a);
      else out.push({ page: a.page, items: [a] });
    }
    return out;
  });
  const toggle = (c: AnnotationColor) => {
    const next = new Set(filter());
    if (next.has(c)) next.delete(c);
    else next.add(c);
    setFilter(next);
  };

  const [version, setVersion] = createSignal(0);
  const off = app.metadata.on('resolved', () => setVersion(version() + 1));
  onCleanup(off);
  const backlinks = createMemo(() => {
    version();
    try {
      return app.metadata.backlinks(ctl.path).filter((b) => b.source !== ctl.store.path);
    } catch {
      return [];
    }
  });

  const rowMenu = (e: MouseEvent, a: PdfAnnotation) => {
    e.preventDefault();
    app.ui.menu(
      [
        { label: 'Copy link', icon: 'link', onClick: () => void navigator.clipboard.writeText(ctl.linkTo({ page: a.page, annotation: a.id }, `p. ${a.page}`)) },
        { label: 'Copy quote', icon: 'quote', disabled: !a.quote, onClick: () => void navigator.clipboard.writeText(a.quote?.exact ?? '') },
        { type: 'separator' },
        { label: 'Delete', icon: 'trash-2', danger: true, onClick: () => ctl.store.remove(a.id) },
      ],
      e,
    );
  };

  return (
    <aside class="pdf-side pdf-side-right" aria-label="Annotations">
      <div class="pdf-side-tabs" role="tablist">
        <button type="button" role="tab" class="pdf-side-tab" aria-selected={props.tab === 'annotations'} onClick={() => props.setTab('annotations')}>
          Annotations <span class="pdf-side-count">{all().length || ''}</span>
        </button>
        <button type="button" role="tab" class="pdf-side-tab" aria-selected={props.tab === 'backlinks'} onClick={() => props.setTab('backlinks')}>
          Linked notes <span class="pdf-side-count">{backlinks().length || ''}</span>
        </button>
      </div>
      <Show when={props.tab === 'annotations'} fallback={<Backlinks ctl={ctl} list={backlinks()} />}>
        <Show when={usedColors().length > 1}>
          <div class="pdf-filter" role="group" aria-label="Filter by color">
            <For each={usedColors()}>{(c) => <button type="button" class={`pdf-swatch c-${c}`} aria-pressed={filter().has(c)} aria-label={`Show ${c}`} title={`Show ${c}`} onClick={() => toggle(c)} />}</For>
            <Show when={filter().size}>
              <button type="button" class="pdf-filter-clear" onClick={() => setFilter(new Set<AnnotationColor>())}>
                Show all
              </button>
            </Show>
          </div>
        </Show>
        <div class="pdf-ann-list">
          <Show when={!all().length && !ctl.embedded().length}>
            <div class="pdf-side-empty">
              <p>No annotations yet.</p>
              <p class="pdf-side-hint">
                Select text and press <kbd class="kbd">H</kbd> to highlight, or <kbd class="kbd">A</kbd> to mark an area.
              </p>
            </div>
          </Show>
          <For each={groups()}>
            {(g) => (
              <section class="pdf-ann-group">
                <h4 class="pdf-ann-page">Page {g.page}</h4>
                <For each={g.items}>
                  {(a) => (
                    <button type="button" class={`pdf-ann-row c-${a.color}`} classList={{ 'is-selected': ctl.selected() === a.id }} onClick={() => void ctl.revealAnnotation(a.id, true)} onContextMenu={(e) => rowMenu(e, a)}>
                      <span class="pdf-ann-tick" aria-hidden="true" />
                      <span class="pdf-ann-body">
                        <span class="pdf-ann-quote" classList={{ 'is-area': a.type === 'area' }}>
                          <Show when={a.type !== 'highlight'}>
                            <Icon name={typeIcon(a)} size={12} class="pdf-ann-type" />
                          </Show>
                          {a.type === 'area' ? 'Area' : a.quote?.exact.replace(/\s+/g, ' ') ?? ''}
                        </span>
                        <Show when={a.note.trim()}>
                          <span class="pdf-ann-note">{a.note}</span>
                        </Show>
                      </span>
                    </button>
                  )}
                </For>
              </section>
            )}
          </For>
          <Show when={ctl.embedded().length}>
            <section class="pdf-ann-group is-embedded">
              <h4 class="pdf-ann-page">
                <Icon name="lock" size={11} /> In the PDF file
              </h4>
              <For each={ctl.embedded()}>
                {(e) => (
                  <button
                    type="button"
                    class="pdf-ann-row is-readonly"
                    title="Saved inside the PDF. Tessera shows it but does not change it."
                    onClick={() => {
                      if (e.rect) {
                        ctl.flashRects(e.page - 1, [e.rect]);
                        void ctl.reader.reveal(e.page - 1, e.rect);
                      } else ctl.navigate(e.page - 1);
                    }}
                  >
                    <span class="pdf-ann-tick" style={e.color ? { background: e.color } : undefined} aria-hidden="true" />
                    <span class="pdf-ann-body">
                      <span class="pdf-ann-quote">{e.contents || e.subtype}</span>
                      <span class="pdf-ann-meta">
                        {e.subtype} · p. {e.page}
                        {e.author ? ` · ${e.author}` : ''}
                      </span>
                    </span>
                  </button>
                )}
              </For>
            </section>
          </Show>
        </div>
        <div class="pdf-side-foot">
          <IconButton icon="undo-2" label="Undo" disabled={!ctl.store.canUndo()} onClick={() => ctl.store.undo()} />
          <IconButton icon="redo-2" label="Redo" disabled={!ctl.store.canRedo()} onClick={() => ctl.store.redo()} />
          <span class="pdf-pop-spacer" />
          <button type="button" class="btn btn-default pdf-extract" disabled={!all().length} onClick={() => void ctl.extractToNote()}>
            <Icon name="file-plus" size={14} />
            Extract to note
          </button>
        </div>
      </Show>
    </aside>
  );
}

function Backlinks(props: { ctl: PdfController; list: { source: string; refs: { subpath: string; original: string }[] }[] }) {
  const ctl = props.ctl;
  const label = (subpath: string) => {
    const t = parsePdfSubpath(subpath);
    if (!t.page) return 'PDF';
    return t.annotation ? `p. ${t.page}, note` : t.chars ? `p. ${t.page}, passage` : t.rect ? `p. ${t.page}, area` : `p. ${t.page}`;
  };
  return (
    <div class="pdf-ann-list">
      <Show when={!props.list.length}>
        <div class="pdf-side-empty">
          <p>No notes link to this PDF yet.</p>
          <p class="pdf-side-hint">Copy a link to a passage with <kbd class="kbd">L</kbd> and paste it into a note.</p>
        </div>
      </Show>
      <For each={props.list}>
        {(b) => (
          <section class="pdf-ann-group">
            <button type="button" class="pdf-bl-note" onClick={() => void ctl.app.workspace.openFile(b.source, { target: 'split-right' })}>
              <Icon name="file-text" size={13} />
              {stem(b.source)}
            </button>
            <div class="pdf-bl-refs">
              <For each={b.refs}>
                {(ref) => (
                  <button type="button" class="pdf-bl-ref" onClick={() => void ctl.openTarget(parsePdfSubpath(ref.subpath))}>
                    {label(ref.subpath)}
                  </button>
                )}
              </For>
            </div>
          </section>
        )}
      </For>
    </div>
  );
}

