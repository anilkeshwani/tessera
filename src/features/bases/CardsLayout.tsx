import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { CellValue, FileNameCell, VaultImage, coverKind, openPath } from './cell';
import type { LayoutProps } from './TableLayout';
import { summaryText } from './TableLayout';
import { parsePropertyId, toStr, type ResultGroup, type ResultRow, type Value } from './engine';

const PAGE = 60;

/**
 * Card grid. Rows render in pages of 60 as the sentinel scrolls into view, which keeps 10,000
 * results cheap without a windowed grid.
 */
export function CardsLayout(props: LayoutProps) {
  const [shown, setShown] = createSignal(PAGE);
  let sentinel!: HTMLDivElement;
  const view = () => props.ctl.view();
  const size = () => (typeof view()?.cardSize === 'number' ? (view()!.cardSize as number) : 220);
  const fit = () => (view()?.imageFit === 'contain' ? 'contain' : 'cover');
  const ratio = () => (typeof view()?.imageAspectRatio === 'number' ? (view()!.imageAspectRatio as number) : 1);
  const imageProp = () => (typeof view()?.image === 'string' ? (view()!.image as string) : '');

  onMount(() => {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setShown((n) => n + PAGE);
    }, { rootMargin: '400px' });
    io.observe(sentinel);
    onCleanup(() => io.disconnect());
  });

  const cover = (row: ResultRow): Value => {
    const id = imageProp();
    if (!id) return null;
    const { kind, name } = parsePropertyId(id);
    if (kind === 'file') return row.file.fileProp(name);
    if (kind === 'formula') {
      const i = props.result.columns.findIndex((c) => c.id === id);
      return i >= 0 ? row.cells[i] : null;
    }
    const v = row.file.note(name);
    return Array.isArray(v) ? (v[0] ?? null) : v;
  };

  const sections = createMemo<{ group: ResultGroup | null; rows: ResultRow[] }[]>(() => {
    const r = props.result;
    let budget = shown();
    const take = (rows: ResultRow[]) => {
      const out = rows.slice(0, Math.max(0, budget));
      budget -= out.length;
      return out;
    };
    return r.groups ? r.groups.map((g) => ({ group: g, rows: take(g.rows) })).filter((s) => s.rows.length > 0) : [{ group: null, rows: take(r.rows) }];
  });

  const Card = (p: { row: ResultRow }) => {
    const c = () => cover(p.row);
    return (
      <div class="bs-card" onClick={(e) => openPath(props.app, p.row.path, e)}>
        <Show when={imageProp()}>
          <div class="bs-card-cover" style={{ 'aspect-ratio': String(ratio()) }}>
            <Show when={coverKind(c()) === 'color'}>
              <div class="bs-card-color" style={{ background: toStr(c()) }} />
            </Show>
            <Show when={coverKind(c()) === 'image'}>
              <VaultImage app={props.app} value={c()} sourcePath={props.sourcePath} class="bs-card-img" />
            </Show>
          </div>
        </Show>
        <div class="bs-card-body">
          <div class="bs-card-title">
            <FileNameCell file={p.row.file} app={props.app} />
          </div>
          <For each={props.result.columns.slice(1).filter((col) => col.id !== imageProp())}>
            {(col, i) => {
              const idx = () => props.result.columns.indexOf(col);
              return (
                <Show when={p.row.cells[idx()] !== null && toStr(p.row.cells[idx()]) !== ''}>
                  <div class="bs-card-field">
                    <span class="bs-card-label">{col.label}</span>
                    <span class="bs-card-value">
                      <CellValue value={p.row.cells[idx()]} app={props.app} sourcePath={props.sourcePath} columnId={col.id} />
                    </span>
                  </div>
                </Show>
              );
            }}
          </For>
        </div>
      </div>
    );
  };

  return (
    <div class="bs-cards-scroll">
      <Show when={props.result.rows.length > 0} fallback={<div class="bs-empty">No results</div>}>
        <For each={sections()}>
          {(s) => (
            <section class="bs-card-section">
              <Show when={s.group}>
                <h4 class="bs-card-group">
                  {s.group!.label} <span class="bs-group-count">{s.group!.rows.length}</span>
                </h4>
              </Show>
              <div class="bs-cards" style={{ 'grid-template-columns': `repeat(auto-fill, minmax(${size()}px, 1fr))` }}>
                <For each={s.rows}>{(row) => <Card row={row} />}</For>
              </div>
            </section>
          )}
        </For>
      </Show>
      <div ref={sentinel} class="bs-sentinel" />
      <Show when={props.result.summaries.some(Boolean)}>
        <div class="bs-card-summaries">
          <For each={props.result.columns}>
            {(c, i) => (
              <Show when={props.result.summaries[i()]}>
                <span class="bs-card-summary">
                  {c.label}: {props.result.summaries[i()]!.name} {summaryText(props.result.summaries[i()])}
                </span>
              </Show>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
