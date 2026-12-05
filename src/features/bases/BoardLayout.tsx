import { DateText } from '@/editor/properties/DateField';
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { Icon } from '@/ui/primitives';
import { dirname, joinPath, basename } from '@/core/path';
import { Card } from './CardsLayout';
import { Chip } from './cell';
import { isoDay } from './editors';
import { LinkValue, parsePropertyId, toStr, type ResultGroup, type Value } from './engine';
import { columnInfos, summaryText, type ColumnInfo, type LayoutProps } from './layout';
import { calcShortLabel, hashColor, sameProperty, tesseraOptions } from './viewOptions';
import { suggestGroups } from './groupSuggestions';

const PAGE = 50;

type Lane = { key: string; label: string; value: Value; group: ResultGroup | null };

/** The raw frontmatter value that puts a page in the lane with group key `v`. */
function rawFor(v: Value): unknown {
  if (v === null) return undefined;
  if (v instanceof Date) return isoDay(v);
  if (v instanceof LinkValue) return v.isUrl ? v.target : `[[${v.resolved?.replace(/\.md$/i, '') ?? v.target}]]`;
  return typeof v === 'number' || typeof v === 'boolean' ? v : toStr(v);
}

/**
 * Board: one lane per value of the grouped property. Dragging a card to another lane rewrites that
 * property in the note (or moves the file when grouped by folder). Lanes with no cards collapse.
 */
export function BoardLayout(props: LayoutProps) {
  const [dragging, setDragging] = createSignal<string | null>(null);
  const [over, setOver] = createSignal<string | null>(null);
  const [limits, setLimits] = createSignal<Record<string, number>>({});
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set());
  const view = () => props.ctl.view();
  const infos = createMemo(() => columnInfos(props));
  const groupId = () => view()?.groupBy?.property ?? '';
  const groupInfo = (): ColumnInfo | undefined => infos().find((i) => sameProperty(i.col.id, groupId()));
  const groupKind = () => parsePropertyId(groupId());
  const chipLike = () => ['select', 'multiselect', 'tags'].includes(groupInfo()?.type ?? 'select');
  const imageProp = () => (typeof view()?.image === 'string' ? (view()!.image as string) : '');
  const [suggestions, setSuggestions] = createSignal<ColumnInfo[]>([]);
  createEffect(() => {
    const columns = infos();
    const rows = props.result.rows;
    const grouped = groupId();
    let cancelled = false;
    setSuggestions([]);
    if (!grouped) void suggestGroups(columns, rows, () => cancelled).then((result) => { if (!cancelled) setSuggestions(result); });
    onCleanup(() => { cancelled = true; });
  });

  /** Lanes for every group in the result, plus empty lanes for options known from colors or the saved group order. */
  const lanes = createMemo<Lane[]>(() => {
    const out: Lane[] = (props.result.groups ?? []).map((g) => ({ key: g.key === null ? '\u0000' : g.label, label: g.label, value: g.key, group: g }));
    const seen = new Set(out.map((l) => l.label));
    const extra = [
      ...Object.keys(tesseraOptions(view()).optionColors?.[groupId().replace(/^note\./, '')] ?? tesseraOptions(view()).optionColors?.[groupId()] ?? {}),
      ...((view()?.groupOrder ?? []).filter((x): x is string => typeof x === 'string')),
    ];
    for (const label of extra) {
      if (seen.has(label)) continue;
      seen.add(label);
      out.push({ key: label, label, value: label, group: null });
    }
    if (!out.some((l) => l.value === null) && props.result.groups) out.push({ key: '\u0000', label: 'None', value: null, group: null });
    return out;
  });

  const canMove = () => {
    const k = groupKind();
    if (k.kind === 'file') return k.name === 'folder';
    return k.kind === 'note' && groupInfo()?.type !== 'multiselect' && groupInfo()?.type !== 'tags';
  };

  const moveTo = async (path: string, lane: Lane) => {
    const k = groupKind();
    const from = props.result.rows.find((r) => r.path === path);
    if (!from || !canMove()) {
      props.app.ui.notice(k.kind === 'formula' ? 'Cards grouped by a formula cannot be moved' : 'Cards grouped by this property cannot be moved');
      return;
    }
    try {
      if (k.kind === 'file') {
        const folder = lane.value === null ? '' : toStr(lane.value);
        if (dirname(path) === folder) return;
        await props.app.files.rename(path, joinPath(folder, basename(path)));
      } else {
        const v = rawFor(lane.value);
        await props.ctl.history.write([{ path, values: { [k.name]: v } }]);
      }
    } catch (e) {
      props.app.ui.notice(`Could not move the card: ${(e as Error).message}`, { kind: 'error' });
    }
  };

  const LaneWindow = () => {
    let board!: HTMLDivElement;
    const [left, setLeft] = createSignal(0);
    const [width, setWidth] = createSignal(1000);
    const [sizes, setSizes] = createSignal({ open: 272, closed: 168, gap: 12 });
    const offsets = createMemo(() => {
      const s = sizes();
      const open = expanded();
      const target = over();
      const out = [0];
      for (const lane of lanes()) out.push(out[out.length - 1] + (lane.group?.rows.length || open.has(lane.key) || target === lane.key ? s.open : s.closed) + s.gap);
      return out;
    });
    const range = createMemo(() => {
      const offsets_ = offsets();
      const count = lanes().length;
      let lo = 0, hi = count;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (offsets_[mid + 1] <= left()) lo = mid + 1;
        else hi = mid;
      }
      let end = lo;
      while (end < count && offsets_[end] < left() + width()) end++;
      return { start: Math.max(0, lo - 1), end: Math.min(count, end + 1) };
    });
    const visible = createMemo(() => lanes().slice(range().start, range().end));
    onMount(() => {
      const measure = () => {
        const css = getComputedStyle(board);
        setWidth(board.clientWidth);
        setSizes({ open: parseFloat(css.getPropertyValue('--db-lane-width')), closed: parseFloat(css.getPropertyValue('--db-lane-closed-width')), gap: parseFloat(css.columnGap) });
      };
      const observer = new ResizeObserver(measure);
      observer.observe(board);
      measure();
      let frame = 0;
      const scroll = () => {
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; setLeft(board.scrollLeft); });
      };
      board.addEventListener('scroll', scroll, { passive: true });
      onCleanup(() => { observer.disconnect(); cancelAnimationFrame(frame); board.removeEventListener('scroll', scroll); });
    });
    return <div ref={board} class="db-board" classList={{ 'is-embed': props.embed }} tabIndex={0} role="region" aria-label="Board groups" title="Use the left and right arrow keys to scroll groups"
      onKeyDown={(e) => {
        if (e.target !== board || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        board.scrollLeft = e.key === 'Home' ? 0 : e.key === 'End' ? board.scrollWidth : board.scrollLeft + (e.key === 'ArrowLeft' ? -1 : 1) * board.clientWidth;
      }} onDragEnd={() => { setDragging(null); setOver(null); }}>
      <Show when={range().start > 0}><div aria-hidden="true" class="db-lane-spacer" style={{ width: `${offsets()[range().start] - sizes().gap}px` }} /></Show>
      <For each={visible()}>{(lane) => <Lane lane={lane} />}</For>
      <Show when={range().end < lanes().length}><div aria-hidden="true" class="db-lane-spacer" style={{ width: `${offsets()[lanes().length] - offsets()[range().end] - sizes().gap}px` }} /></Show>
    </div>;
  };

  const toggleLane = (key: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const Lane = (p: { lane: Lane }) => {
    const rows = () => p.lane.group?.rows ?? [];
    const empty = () => rows().length === 0;
    const isOpen = () => !empty() || expanded().has(p.lane.key) || over() === p.lane.key;
    const limit = () => limits()[p.lane.key] ?? PAGE;
    return (
      <section
        class="db-lane"
        classList={{ 'is-collapsed': !isOpen(), 'is-over': over() === p.lane.key && !!dragging() }}
        aria-label={`${p.lane.label}, ${rows().length} pages`}
        onDragOver={(e) => {
          if (!dragging()) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
          setOver(p.lane.key);
        }}
        onDragLeave={(e) => {
          if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) setOver((o) => (o === p.lane.key ? null : o));
        }}
        onDrop={(e) => {
          e.preventDefault();
          const path = dragging();
          setDragging(null);
          setOver(null);
          if (path && !rows().some((r) => r.path === path)) void moveTo(path, p.lane);
        }}
      >
        <header class="db-lane-head">
          <button type="button" class="db-lane-toggle" aria-expanded={isOpen()} title={isOpen() ? undefined : 'Show this group'} onClick={() => empty() && toggleLane(p.lane.key)}>
            <Show when={chipLike() && p.lane.value !== null} fallback={<span class="db-group-label"><Show when={p.lane.value instanceof Date} fallback={p.lane.label}><DateText app={props.app} value={p.lane.value} withTime={groupInfo()?.type === 'datetime'} /></Show></span>}>
              <Chip label={p.lane.label} color={groupInfo()?.color(p.lane.label) ?? hashColor(p.lane.label)} />
            </Show>
            <span class="db-group-count">{rows().length}</span>
          </button>
          <Show when={isOpen() && props.ctl.writable() && canMove()}>
            <button
              type="button"
              class="db-icon-btn db-lane-add"
              aria-label={`New page in ${p.lane.label}`}
              onClick={() => {
                const k = groupKind();
                const v = rawFor(p.lane.value);
                props.newPage(k.kind === 'note' && v !== undefined ? { [k.name]: v } : undefined);
              }}
            >
              <Icon name="plus" size={14} />
            </button>
          </Show>
        </header>
        <Show when={isOpen()}>
          <div class="db-lane-body">
            <For each={rows().slice(0, limit())}>
              {(row) => (
                <div class="db-lane-card" classList={{ 'is-dragging': dragging() === row.path }}>
                  <Card
                    props={props}
                    row={row}
                    infos={infos().filter((i) => !sameProperty(i.col.id, groupId()))}
                    cover={!!imageProp()}
                    imageProp={imageProp()}
                    draggable={props.ctl.writable() && canMove()}
                    onDragStart={(e) => {
                      setDragging(row.path);
                      if (e.dataTransfer) {
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', row.path);
                      }
                    }}
                  />
                </div>
              )}
            </For>
            <Show when={rows().length > limit()}>
              <button type="button" class="db-btn is-ghost db-lane-more" onClick={() => setLimits((l) => ({ ...l, [p.lane.key]: limit() + PAGE }))}>
                Show {Math.min(PAGE, rows().length - limit())} more
              </button>
            </Show>
            <For each={infos()}>
              {(info) => (
                <Show when={p.lane.group?.summaries[info.index]}>
                  <div class="db-lane-calc">
                    <span class="db-calc-label">{info.col.label} {calcShortLabel(p.lane.group!.summaries[info.index]!.name)}</span>
                    <span class="db-calc-value">{summaryText(p.lane.group!.summaries[info.index], info, props.app)}</span>
                  </div>
                </Show>
              )}
            </For>
          </div>
        </Show>
      </section>
    );
  };

  return (
    <Show
      when={groupId()}
      fallback={
        <div class="db-state">
          <Icon name="kanban" size={28} class="db-state-icon" />
          <div class="db-state-title">Choose how to group the board</div>
          <div class="db-state-text">A board has a column for each value of one property, such as Status.</div>
          <div class="db-state-actions">
            <For each={suggestions()}>
              {(i) => (
                <button type="button" class="db-btn" onClick={() => props.ctl.editView((v) => (v.groupBy = { property: i.col.id, direction: 'ASC' }))}>
                  Group by {i.col.label}
                </button>
              )}
            </For>
          </div>
          <Show when={!suggestions().length}><div class="db-state-text">Choose a property with a few shared values from the Group menu.</div></Show>
        </div>
      }
    >
      <LaneWindow />
    </Show>
  );
}
