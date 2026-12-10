import { DateText } from '@/editor/properties/DateField';
import { createMemo, createRenderEffect, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Icon } from '@/ui/primitives';
import { CellValue, Chip, coverKind, fileTitle, firstEmbeddedImage, VaultImage } from './cell';
import { parsePropertyId, toStr, type ResultGroup, type ResultRow, type Value } from './engine';
import { columnInfos, type ColumnInfo, type LayoutProps } from './layout';
import { editTessera, sameProperty, tesseraOptions } from './viewOptions';
import { openRow, rowOpenTarget } from './rowOpen';
import { createGroupDrag } from './GroupDrag';
import { keyedList } from './keyed';

const PAGE = 60;

/** Value used as a card's cover: the view's image property, else the first image the note embeds. */
export function coverValue(props: LayoutProps, row: ResultRow, imageProp: string): Value {
  if (imageProp) {
    const { kind, name } = parsePropertyId(imageProp);
    if (kind === 'file') return row.file.fileProp(name);
    if (kind === 'formula') return row.cover ?? null;
    const v = row.file.note(name);
    return Array.isArray(v) ? (v[0] ?? null) : v;
  }
  return firstEmbeddedImage(props.app, row.path);
}

export function CardCover(p: { props: LayoutProps; row: ResultRow; imageProp: string }) {
  const c = createMemo(() => coverValue(p.props, p.row, p.imageProp));
  const kind = createMemo(() => coverKind(c()));
  const fit = () => p.props.ctl.view()?.imageFit === 'contain';
  return (
    <div class="db-card-cover" classList={{ 'is-contain': fit(), 'is-empty': !kind() }}>
      <Show when={!kind()}><Icon name="file-text" class="db-card-cover-icon" /></Show>
      <Show when={kind() === 'color'}>
        <div class="db-card-color" style={{ background: toStr(c()) }} />
      </Show>
      <Show when={kind() === 'image'}>
        <VaultImage app={p.props.app} value={c()} sourcePath={p.row.path} class="db-card-img" />
      </Show>
    </div>
  );
}

/** One gallery card: cover, title and the view's properties. */
function Card(p: { props: LayoutProps; row: ResultRow; infos: ColumnInfo[]; cover: boolean; imageProp: string; menu: (at: MouseEvent | { x: number; y: number }) => void }) {
  const props = p.props;
  const fields = () => p.infos.filter((i) => i.index > 0 && i.col.id !== p.imageProp && !(p.row.cells[i.index] === null || toStr(p.row.cells[i.index]) === ''));
  const open = (e: MouseEvent | KeyboardEvent) => openRow(props.app, p.row.path, rowOpenTarget(e), props.peek);
  return (
    <article
      class="db-card"
      classList={{ 'is-peeked': props.peeked?.() === p.row.path }}
      tabIndex={0}
      role="button"
      aria-label={fileTitle(p.row.file)}
      onClick={open}
      onContextMenu={(e) => {
        e.preventDefault();
        p.menu(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open(e);
        } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          p.menu({ x: r.left, y: r.bottom });
        }
      }}
    >
      <Show when={p.cover}><CardCover props={props} row={p.row} imageProp={p.imageProp} /></Show>
      <div class="db-card-body">
        <div class="db-card-title">
          <Icon name="file-text" size={14} class="db-card-icon" />
          <span class="bs-filename">{fileTitle(p.row.file)}</span>
        </div>
        <For each={fields()}>
          {(info) => (
            <div class="db-card-field" title={info.col.label}>
              <CellValue value={p.row.cells[info.index]} app={props.app} sourcePath={props.sourcePath} rowPath={p.row.path} peek={props.peek} type={info.type} numberFormat={info.numberFormat} color={info.color} />
            </div>
          )}
        </For>
      </div>
    </article>
  );
}

/**
 * Gallery of cards in a responsive grid. Cards render in pages of 60 as the end of the list
 * scrolls into view, which keeps 10,000 results cheap without a windowed grid.
 */
export function CardsLayout(props: LayoutProps) {
  const [shown, setShown] = createSignal(PAGE);
  let sentinel!: HTMLDivElement;
  let scroller!: HTMLDivElement;
  const { bindGroup, Grip, Feedback, rowMenu } = createGroupDrag(props, () => scroller);
  const view = () => props.ctl.view();
  const size = () => (typeof view()?.cardSize === 'number' ? Math.max(140, Math.min(600, view()!.cardSize as number)) : 240);
  const imageProp = () => (typeof view()?.image === 'string' ? (view()!.image as string) : '');
  const infos = createMemo(() => columnInfos(props));
  const collapsed = createMemo(() => new Set(tesseraOptions(view()).collapsed ?? []));

  onMount(() => {
    const io = new IntersectionObserver((entries) => {
      if (shown() < props.result.rows.length && entries.some((e) => e.isIntersecting)) setShown((n) => Math.min(n + PAGE, props.result.rows.length));
    }, { root: scroller, rootMargin: '600px' });
    io.observe(sentinel);
    onCleanup(() => io.disconnect());
  });

  const sections = createMemo<{ group: ResultGroup | null; rows: ResultRow[] }[]>(() => {
    const r = props.result;
    let budget = shown();
    const take = (rows: ResultRow[]) => {
      const out = rows.slice(0, Math.max(0, budget));
      budget -= out.length;
      return out;
    };
    return r.groups
      ? r.groups.map((g) => ({ group: g, rows: collapsed().has(g.label) ? [] : take(g.rows) }))
      : [{ group: null, rows: take(r.rows) }];
  });
  // Sections and cards keep their elements across re-evaluations, so a focused card stays focused.
  const keyedSections = keyedList(sections, (s) => s.group === null ? 'all' : s.group.key === null ? 'none' : `value:${s.group.label}`);
  // Covers show when the view names an image property, or when any card in view embeds an image.
  const showCover = createMemo(() => !!imageProp() || sections().some((s) => s.rows.some((r) => firstEmbeddedImage(props.app, r.path) !== null)));
  const groupInfo = () => infos().find((i) => sameProperty(i.col.id, view()?.groupBy?.property));
  const toggle = (label: string) =>
    props.ctl.editView((v) =>
      editTessera(v, (t) => {
        const s = new Set(t.collapsed ?? []);
        if (s.has(label)) s.delete(label);
        else s.add(label);
        t.collapsed = [...s];
      }),
    );

  return (
    <div ref={scroller} tabIndex={-1} class="db-gallery-scroll" classList={{ 'is-embed': props.embed }}>
      <Show when={props.result.groups}><Feedback /></Show>
      <For each={keyedSections()}>
        {(entry) => {
          const s = entry.item;
          const cards = keyedList(() => s().rows, (row) => row.path);
          return (
            <section ref={(el) => createRenderEffect(() => bindGroup(el, s().group ?? undefined))} class="db-gallery-section">
              <Show when={s().group}>
                {(g) => (
                  <button type="button" class="db-section-head" aria-expanded={!collapsed().has(g().label)} onClick={() => toggle(g().label)}>
                    <Icon name="chevron-right" size={14} class={`db-group-chevron${!collapsed().has(g().label) ? ' is-open' : ''}`} />
                    <Show when={g().key !== null && ['select', 'multiselect', 'tags'].includes(groupInfo()?.type ?? '')} fallback={<span class="db-group-label"><Show when={g().key instanceof Date} fallback={g().label}><DateText app={props.app} value={g().key} withTime={groupInfo()?.type === 'datetime'} /></Show></span>}>
                      <Chip label={g().label} color={groupInfo()!.color(g().label)} />
                    </Show>
                    <span class="db-group-count">{g().rows.length}</span>
                  </button>
                )}
              </Show>
              <Show when={s().rows.length}>
                <div class="db-gallery" style={{ 'grid-template-columns': `repeat(auto-fill, minmax(min(100%, ${size()}px), 1fr))` }}>
                  <For each={cards()}>{({ item: row }) => {
                    const card = <Card props={props} row={row()} infos={infos()} cover={showCover()} imageProp={imageProp()}
                      menu={(at) => rowMenu(row(), s().group ?? undefined, at)} />;
                    return s().group ? <div class="db-gallery-entry">{card}<Grip row={row()} group={s().group!} /></div> : card;
                  }}</For>
                  <Show when={!s().group && props.ctl.writable() && s().rows.length === props.result.rows.length}>
                    <button type="button" class="db-card db-card-new" onClick={() => props.newPage()}>
                      <Icon name="plus" size={16} />
                      <span>New page</span>
                    </button>
                  </Show>
                </div>
              </Show>
            </section>
          );
        }}
      </For>
      <div ref={sentinel} class="db-sentinel" />
    </div>
  );
}
