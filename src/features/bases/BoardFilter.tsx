import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { fold } from '@/core/search/fold';
import { yieldTask } from '@/core/yieldTask';
import { Icon } from '@/ui/primitives';
import { boardTitle } from './BoardCard';
import { parsePropertyId, toStr, type ResultRow } from './engine';
import type { LayoutProps } from './layout';
import { Popover } from './ui/Popover';

type Criteria = { text: string; fields: { id: string; value: string }[] };
const blank = (): Criteria => ({ text: '', fields: [{ id: '', value: '' }, { id: '', value: '' }] });

export function createBoardFilter(props: LayoutProps) {
  const [draft, setDraft] = createSignal(blank());
  const [applied, setApplied] = createSignal(blank());
  const [matches, setMatches] = createSignal<Set<string> | null>(null);
  const [working, setWorking] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const count = createMemo(() => Number(!!draft().text.trim()) + draft().fields.filter((f) => f.id && f.value.trim()).length);
  const update = (criteria: Criteria) => {
    setDraft(criteria);
    clearTimeout(timer);
    if (count()) timer = setTimeout(() => setApplied(criteria), 120);
    else setApplied(criteria);
  };
  onCleanup(() => clearTimeout(timer));

  createEffect(() => {
    const criteria = applied();
    const words = fold(criteria.text).split(/\s+/).filter(Boolean);
    const fields = criteria.fields.filter((f) => f.id && f.value.trim()).map((f) => {
      const col = props.result.columns.findIndex((c) => c.id === f.id);
      const { kind, name } = parsePropertyId(f.id);
      const value = (r: ResultRow) => col >= 0 ? r.cells[col] : kind === 'file' ? r.file.fileProp(name) : r.file.note(name);
      return { value, needle: fold(f.value.trim()) };
    });
    if (!words.length && !fields.length) {
      setMatches(null);
      setWorking(false);
      return;
    }
    const rows = props.result.rows;
    const titles = props.app.titles?.get();
    if (words.length) titles?.version();
    let stopped = false;
    onCleanup(() => { stopped = true; });
    setWorking(true);
    void (async () => {
      const hits = new Set<string>();
      let start = performance.now();
      for (let i = 0; i < rows.length; i++) {
        if (i % 64 === 0 && performance.now() - start > 4) {
          await yieldTask();
          if (stopped) return;
          start = performance.now();
        }
        const row = rows[i];
        const title = words.length ? fold(boardTitle(props, row)) : '';
        if (words.every((word) => title.includes(word)) && fields.every((f) => fold(toStr(f.value(row))).includes(f.needle))) hits.add(row.path);
      }
      setMatches(hits);
      setWorking(false);
    })();
  });

  return { draft, update, clear: () => update(blank()), count, matches, working };
}

export function BoardFilter(p: { layout: LayoutProps; filter: ReturnType<typeof createBoardFilter>; calendar?: boolean; compact?: boolean }) {
  const [anchor, setAnchor] = createSignal<HTMLButtonElement>();
  const properties = createMemo(() => p.layout.ctl.availableProperties().filter((c) => c.kind !== 'formula' || p.layout.result.columns.some((col) => col.id === c.id)));
  return (
    <>
      <button type="button" class="db-btn is-ghost db-board-filter-btn" classList={{ 'is-active': p.filter.count() > 0 }}
        aria-label="Quick filter" title="Quick filter" aria-haspopup="dialog" aria-expanded={!!anchor()} onClick={(e) => setAnchor(anchor() ? undefined : e.currentTarget)}>
        <Icon name={p.compact ? "list-checks" : "filter"} size={14} /><Show when={!p.compact}>Quick filter</Show>
        <Show when={p.filter.count()}><span class="db-board-filter-count">{p.filter.count()}</span></Show>
      </button>
      <Show when={p.filter.count()}>
        <button type="button" class="db-icon-btn" aria-label="Clear quick filters" title="Clear quick filters" onClick={() => p.filter.clear()}>
          <Icon name="x" size={14} />
        </button>
      </Show>
      <Show when={anchor()}>{(el) => (
        <Popover anchor={el()} label="Quick filter" class="db-board-filter-pop" onClose={() => setAnchor(undefined)}>
          <p class="db-board-filter-help">Temporary filters for this {p.calendar ? 'calendar' : 'board'}.</p>
          <label class="db-board-filter-label">
            {p.calendar ? 'Entry title' : 'Card title'}
            <input class="db-input" data-autofocus placeholder={p.calendar ? 'Find an entry…' : 'Find a card…'} value={p.filter.draft().text}
              onInput={(e) => p.filter.update({ ...p.filter.draft(), text: e.currentTarget.value })} />
          </label>
          <For each={[0, 1]}>{(i) => {
            const field = () => p.filter.draft().fields[i];
            const change = (update: Partial<Criteria['fields'][number]>) =>
              p.filter.update({ ...p.filter.draft(), fields: p.filter.draft().fields.map((f, j) => j === i ? { ...f, ...update } : f) });
            return (
              <div class="db-board-filter-row">
                <select class="db-select" aria-label={`Quick filter property ${i + 1}`} value={field().id} onChange={(e) => change({ id: e.currentTarget.value })}>
                  <option value="">Choose a property</option>
                  <For each={properties()}>{(col) => <option value={col.id}>{col.label}</option>}</For>
                </select>
                <input class="db-input" aria-label={`Quick filter value ${i + 1}`} placeholder="Contains…" disabled={!field().id}
                  value={field().value} onInput={(e) => change({ value: e.currentTarget.value })} />
              </div>
            );
          }}</For>
          <Show when={p.filter.count()}><button type="button" class="db-btn is-ghost" onClick={() => p.filter.clear()}>Clear all</button></Show>
        </Popover>
      )}</Show>
    </>
  );
}
