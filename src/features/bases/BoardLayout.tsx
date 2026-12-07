import { DateText } from '@/editor/properties/DateField';
import { basename, dirname, joinPath } from '@/core/path';
import { Icon } from '@/ui/primitives';
import type { MenuItem } from '@/ui/api';
import { batch, createEffect, createMemo, createSelector, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, untrack, type JSX } from 'solid-js';
import { BoardCard, boardTitle } from './BoardCard';
import { BoardFilter, createBoardFilter } from './BoardFilter';
import { laneKey, orderedCards, orderFits, patchLaneOrders, placeCards, renameLane, type BoardOptions, type CardPlacement } from './boardOrder';
import { trackBoardPointer } from './boardPointer';
import { resolveBoardPath } from './boardPaths';
import { coverValue } from './CardsLayout';
import { Chip } from './cell';
import type { ViewHistoryChange } from './editHistory';
import { rawValue } from './editors';
import { isEmptyValue, LinkValue, parsePropertyId, toStr, type ResultGroup, type ResultRow, type Value } from './engine';
import { Portal } from 'solid-js/web';
import { suggestGroups } from './groupSuggestions';
import { columnInfos, summaryText, type ColumnInfo, type LayoutProps } from './layout';
import { calcShortLabel, columnType, hashColor, sameProperty, tesseraOptions, type TesseraViewOptions } from './viewOptions';

type Lane = { key: string; label: string; value: Value; group?: ResultGroup };
type Drag = { kind: 'card'; lane: string; paths: Set<string>; rows: ResultRow[]; index: number; label: string; keyboard: boolean }
  | { kind: 'lane'; lane: string; label: string; keyboard: false };
type Drop = CardPlacement;
type Point = { x: number; y: number };
type CardGeometry = { top(index: number): number; at(offset: number): number; cover(index: number): boolean };
type Metrics = { lane: number; closed: number; gap: number; inset: number; base: number; field: number; cover: number; cardGap: number };
const NO_ROWS: ResultRow[] = [];
const NO_OPTIONS: BoardOptions = {};
const sameList = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((item, i) => item === b[i]);
const ORDER_LIMIT_MESSAGE = 'Manual order has reached its storage limit. Switch to View sort to move cards between lanes.';
const sameDrop = (a: Drop | null, b: Drop | null) => a?.lane === b?.lane && a?.index === b?.index;

function noteLaneValue(lane: Lane, property: string): unknown {
  const value = lane.value;
  if (value === null) return undefined;
  if (value instanceof LinkValue) {
    if (value.isUrl) return value.target;
    return `[[${value.resolved?.replace(/\.md$/i, '') ?? value.target}${value.subpath}${value.display ? `|${value.display}` : ''}]]`;
  }
  const representative = lane.group?.rows[0];
  return representative ? rawValue(representative, property) : value;
}

function cardGeometry(rows: ResultRow[], pitch: number, coverHeight: number, hasCover?: (row: ResultRow) => boolean): CardGeometry {
  if (!hasCover) return { top: (i) => i * pitch, at: (y) => Math.floor(y / pitch), cover: () => false };
  const ends = new Uint32Array(rows.length + 1);
  for (let i = 0; i < rows.length; i++) ends[i + 1] = ends[i] + pitch + (hasCover(rows[i]) ? coverHeight : 0);
  return {
    top: (i) => ends[Math.max(0, Math.min(rows.length, i))],
    cover: (i) => ends[i + 1] - ends[i] > pitch,
    at: (y) => {
      let lo = 0;
      let hi = rows.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (ends[mid + 1] <= y) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    },
  };
}

function edgeStep(point: number, from: number, to: number): number {
  if (point < from || point > to) return 0;
  const margin = Math.min(48, (to - from) / 3);
  if (point < from + margin) return -Math.ceil((from + margin - point) / 3);
  if (point > to - margin) return Math.ceil((point - to + margin) / 3);
  return 0;
}

export function BoardLayout(props: LayoutProps & { toolbar: () => HTMLElement | undefined; emptyState: () => JSX.Element }) {
  const { app, ctl } = props;
  const groupId = createMemo(() => ctl.view()?.groupBy?.property ?? '');
  const kind = createMemo(() => parsePropertyId(groupId()));
  const groupType = createMemo(() => {
    const id = groupId();
    const column = props.result.columns.find((c) => sameProperty(c.id, id));
    return columnType(app, ctl.view(), column ?? { id, ...kind(), label: id });
  });
  const canCross = () => kind().kind === 'file' ? kind().name === 'folder'
    : kind().kind === 'note' && !['multiselect', 'tags', 'links'].includes(groupType());
  const canSaveBoard = () => !!ctl.currentPath() && ctl.writable();
  const canAdd = () => canSaveBoard() && kind().kind === 'note' && ['select', 'text'].includes(groupType());
  const options = createMemo(() => {
    const board = tesseraOptions(ctl.view()).board;
    return board && (!board.property || sameProperty(board.property, groupId())) ? board : NO_OPTIONS;
  });
  const manual = () => options().sort !== 'view';
  const compact = () => options().size === 'compact';
  const image = createMemo(() => typeof ctl.view()?.image === 'string' ? ctl.view()!.image as string : '');
  const format = createMemo(() => {
    const t = tesseraOptions(ctl.view());
    return [t.columnTypes, t.numberFormat, t.optionColors];
  }, undefined, { equals: sameList });
  const columns = createMemo(() => props.result.columns);
  const infos = createMemo(() => {
    format();
    columns();
    return untrack(() => columnInfos(props));
  });
  const fields = createMemo(() => infos().filter((i) => i.type !== 'title' && !sameProperty(i.col.id, groupId()) && !sameProperty(i.col.id, image())));
  const summaries = createMemo(() => infos().filter((i) => !!i.col.summary));
  const [suggestions, setSuggestions] = createSignal<ColumnInfo[]>([]);
  createEffect(() => {
    if (groupId()) return;
    const candidates = infos();
    const rows = props.result.rows;
    let stopped = false;
    setSuggestions([]);
    void suggestGroups(candidates, rows, () => stopped).then((result) => { if (!stopped) setSuggestions(result); });
    onCleanup(() => { stopped = true; });
  });

  const filter = createBoardFilter(props);
  const [selection, setSelection] = createSignal<Set<string>>(new Set());
  const isSelected = createSelector(selection, (path: string, paths) => paths.has(path));
  let anchor: { lane: string; path: string } | undefined;
  const [drag, setDrag] = createSignal<Drag | null>(null);
  const [drop, setDrop] = createSignal<Drop | null>(null, { equals: sameDrop });
  const [announcement, announce] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [progress, setProgress] = createSignal('');
  const [adding, setAdding] = createSignal(false);
  const instructions = createUniqueId();

  const emptyKey = laneKey(null);
  const lanes = createMemo(() => {
    const map = new Map<string, Lane>();
    const group = groupId();
    const colors = tesseraOptions(ctl.view()).optionColors;
    for (const g of props.result.groups ?? []) {
      const key = laneKey(g.key === null ? null : g.label);
      map.set(key, { key, label: g.label, value: g.key, group: g });
    }
    const extra = new Set([
      ...Object.keys(colors?.[group] ?? colors?.[kind().name] ?? {}),
      ...(ctl.view()?.groupOrder ?? []).filter((v): v is string => typeof v === 'string'),
      ...(Array.isArray(options().added) ? options().added! : []),
    ]);
    for (const label of extra) {
      if (typeof label !== 'string') continue;
      const key = laneKey(label);
      if (!map.has(key)) map.set(key, { key, label, value: label });
    }
    if (!map.has(emptyKey)) map.set(emptyKey, { key: emptyKey, label: 'None', value: null });
    return map;
  });
  const keys = createMemo(() => {
    const remaining = new Set(lanes().keys());
    const order = Array.isArray(options().laneOrder) ? options().laneOrder! : [];
    return [...order.filter((key) => remaining.delete(key)), ...remaining];
  }, undefined, { equals: sameList });
  const hidden = createMemo(() => new Set(Array.isArray(options().hidden) ? options().hidden : []));
  const collapsed = createMemo(() => new Set(Array.isArray(options().collapsed) ? options().collapsed : []));
  const visibleKeys = createMemo(() => keys().filter((key) => !hidden().has(key)), undefined, { equals: sameList });
  const laneParts = new Map<string, { body?: HTMLDivElement; head?: HTMLElement; cards(): ResultRow[]; geometry(): CardGeometry }>();
  const fullRows = (key: string) => {
    const rows = lanes().get(key)?.group?.rows ?? NO_ROWS;
    const paths = options().cardOrder?.[key];
    return manual() && paths ? orderedCards(rows, paths) : rows;
  };
  const matching = (rows: ResultRow[]) => {
    const hits = filter.matches();
    return hits ? rows.filter((row) => hits.has(row.path)) : rows;
  };
  const rowsIn = (key: string) => laneParts.get(key)?.cards() ?? matching(fullRows(key));

  const editBoard = (mutate: (board: BoardOptions, t: TesseraViewOptions) => BoardOptions, name = ctl.view()?.name, property = groupId()) => {
    const i = ctl.def().views.findIndex((v) => v.name === name && sameProperty(v.groupBy?.property, property));
    if (i < 0 || !canSaveBoard()) return;
    ctl.editOptions(i, (t) => {
      const old = t.board;
      t.board = { ...mutate(old?.property && !sameProperty(old.property, property) ? NO_OPTIONS : old ?? NO_OPTIONS, t), property };
    });
  };
  const updateList = (field: 'hidden' | 'collapsed', key: string) => {
    const stored = options()[field];
    const add = !Array.isArray(stored) || !stored.includes(key);
    const index = positions().get(key);
    const left = board?.scrollLeft ?? 0;
    const laneLeft = index === undefined ? left : offsets()[index];
    editBoard((o) => {
      const values = new Set(Array.isArray(o[field]) ? o[field] : []);
      if (add) values.add(key);
      else values.delete(key);
      return { ...o, [field]: [...values] };
    });
    if (!board) return;
    const next = positions().get(key);
    board.scrollLeft = next === undefined ? left : left + offsets()[next] - laneLeft;
    setScrollX(board.scrollLeft);
  };

  const apply = async (job: () => Promise<void>, success: string) => {
    if (busy()) return;
    setBusy(true);
    try {
      await job();
      announce(success);
    } catch (e) {
      const message = (e as Error).message;
      announce(message);
      app.ui.notice(message, { kind: 'error' });
    } finally {
      setProgress('');
      setBusy(false);
    }
  };

  const orderHistory = (before: BoardOptions['cardOrder'], after: BoardOptions['cardOrder'], name: string | undefined, property: string): ViewHistoryChange => {
    const lanes = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})].filter((key) => before?.[key] !== after?.[key]));
    const pick = (order: BoardOptions['cardOrder']) => Object.fromEntries([...lanes].flatMap((key) => order?.[key] ? [[key, order[key]]] : []));
    const previous = pick(before);
    const next = pick(after);
    const save = (order: BoardOptions['cardOrder']) => editBoard((o) => {
      const cardOrder = patchLaneOrders(o.cardOrder, order, lanes, (path) => resolveBoardPath(app, path));
      if (!orderFits(cardOrder)) throw new Error(ORDER_LIMIT_MESSAGE);
      return { ...o, cardOrder };
    }, name, property);
    save(next);
    return {
      undo: () => save(previous), redo: () => save(next),
      bytes: 2 * (JSON.stringify(previous).length + JSON.stringify(next).length),
    };
  };

  const focusCard = (key: string, path: string) => {
    revealLane(key);
    const part = laneParts.get(key);
    if (!part?.body) { part?.head?.focus({ preventScroll: true }); return; }
    const index = part.cards().findIndex((r) => r.path === path);
    if (index < 0) return;
    revealSlot(key, index);
    part.body.querySelector<HTMLElement>(`[data-board-card="${CSS.escape(path)}"]`)?.focus({ preventScroll: true });
  };

  const moveCards = (moving: Extract<Drag, { kind: 'card' }>, target: Drop) => {
    const lane = lanes().get(target.lane);
    if (!lane || !canSaveBoard()) return;
    const allRows = fullRows(target.lane);
    const targetPaths = new Set(allRows.map((r) => r.path));
    const cross = moving.rows.filter((r) => !targetPaths.has(r.path));
    if (cross.length && !canCross()) return;
    if (!cross.length && !manual()) return;
    const group = kind();
    if (group.kind === 'note' && cross.some((r) => r.file.rec.ext !== 'md')) {
      app.ui.notice('Only notes can change this property', { kind: 'error' });
      return;
    }
    const visible = rowsIn(target.lane);
    const paths = allRows.map((r) => r.path);
    const after = visible[target.index];
    const before = visible[target.index - 1];
    const index = collapsed().has(target.lane) || !manual() ? paths.length
      : after ? paths.indexOf(after.path) : before ? paths.indexOf(before.path) + 1 : paths.length;
    const dest = { lane: target.lane, index };
    const order = options().cardOrder;
    const lifted = [...moving.paths];
    const folderMoves = group.kind === 'file' ? new Map(cross.map((r) => [r.path, joinPath(lane.value === null ? '' : toStr(lane.value), basename(r.path))])) : new Map<string, string>();
    const next = manual() ? placeCards(order, paths, lifted, dest, folderMoves) : order;
    if (!orderFits(next)) {
      app.ui.notice(ORDER_LIMIT_MESSAGE, { kind: 'error' });
      return;
    }
    if (!cross.length && next === order) {
      announce('Card position unchanged');
      return;
    }
    const name = ctl.view()?.name;
    const property = groupId();
    const previous = props.result;
    const restoreOrder = () => next === order ? undefined : orderHistory(order, next, name, property);
    void apply(async () => {
      if (folderMoves.size) {
        const transfer = async (pairs: [string, string][]) => {
          const destinations = new Set(pairs.map(([, to]) => to));
          if (pairs.length !== destinations.size || pairs.some(([from, to]) => !app.vault.get(from) || app.vault.get(to))) {
            throw new Error('Could not move the cards because a file is missing or the destination already exists');
          }
          const done: [string, string][] = [];
          try {
            for (const [from, to] of pairs) {
              await app.files.rename(from, to);
              done.push([from, to]);
            }
          } catch (e) {
            for (const [from, to] of done.reverse()) await app.files.rename(to, from);
            throw e;
          }
        };
        const forward = [...folderMoves];
        const backward = forward.map(([from, to]): [string, string] => [to, from]);
        await ctl.history.perform(async () => {
          await transfer(forward);
          const history = restoreOrder();
          return {
            bytes: history?.bytes,
            undo: async () => { await transfer(backward); await history?.undo(); },
            redo: async () => { await transfer(forward); await history?.redo(); },
          };
        });
      } else {
        await ctl.history.write(cross.map((r) => ({
          path: r.path, values: { [group.name]: noteLaneValue(lane, group.name) },
          expected: { [group.name]: rawValue(r, group.name) },
        })), { finish: restoreOrder });
      }
      if (moving.keyboard) {
        const first = moving.rows[0].path;
        setPendingFocus({ lane: target.lane, path: folderMoves.get(first) ?? first, previous: cross.length ? previous : undefined });
      }
    }, `Moved ${moving.rows.length === 1 ? moving.label : `${moving.rows.length} cards`} to ${lane.label}`);
  };

  const reorderLane = (from: string, to: string, after: boolean) => {
    const current = keys();
    if (from === to || !current.includes(from) || !current.includes(to)) return;
    const result = current.filter((key) => key !== from);
    result.splice(result.indexOf(to) + Number(after), 0, from);
    if (sameList(current, result)) return;
    const name = ctl.view()?.name;
    const property = groupId();
    const previous = options().laneOrder;
    const save = (laneOrder: string[] | undefined) => editBoard((o) => ({ ...o, laneOrder }), name, property);
    void apply(() => ctl.history.perform(() => {
      save(result);
      return { undo: () => save(previous), redo: () => save(result) };
    }), `Moved ${lanes().get(from)?.label}`);
  };

  const newIn = (lane: Lane) => {
    const k = kind();
    if (k.kind === 'file') props.newPage(undefined, lane.value === null ? '' : toStr(lane.value));
    else props.newPage({ [k.name]: noteLaneValue(lane, k.name) });
  };
  const addLane = (label: string) => {
    const clean = label.trim();
    if (!clean) return;
    const key = laneKey(clean);
    if (lanes().has(key)) {
      app.ui.notice('A lane with that name already exists', { kind: 'error' });
      return;
    }
    const laneOrder = [...keys(), key];
    editBoard((o) => ({
      ...o, added: [...new Set([...(o.added ?? []), clean])],
      laneOrder,
    }));
    setAdding(false);
    revealLane(key);
    laneParts.get(key)?.head?.focus({ preventScroll: true });
  };

  const rename = async (lane: Lane) => {
    const input = await app.ui.prompt({ title: `Rename ${lane.label}`, value: lane.label, confirmLabel: 'Preview rename' });
    const label = input?.trim();
    if (!label || label === lane.label) return;
    const to = laneKey(label);
    if (lanes().has(to)) {
      app.ui.notice('A lane with that name already exists', { kind: 'error' });
      return;
    }
    const property = groupId();
    const name = ctl.view()?.name;
    const k = kind();
    const rows = (ctl.result()?.groups?.find((g) => g.key !== null && laneKey(g.label) === lane.key)?.rows ?? NO_ROWS)
      .filter((r) => r.file.rec.ext === 'md');
    const changes = rows.map((r) => ({ path: r.path, values: { [k.name]: label }, expected: { [k.name]: rawValue(r, k.name) } }));
    const count = rows.length;
    if (!await app.ui.confirm({
      title: `Rename ${lane.label} to ${label}?`,
      message: count ? `The ${k.name} property changes in ${count} ${count === 1 ? 'note' : 'notes'} in this view.` : 'This empty lane has no notes to update.',
      confirmLabel: 'Rename lane',
    })) return;
    const previous = options();
    const next = renameLane(previous, lane.key, to, lane.label, label);
    next.laneOrder = keys().map((key) => key === lane.key ? to : key);
    const colorId = tesseraOptions(ctl.view()).optionColors?.[property] ? property : k.name;
    const prevColors = tesseraOptions(ctl.view()).optionColors?.[colorId];
    const nextColors = prevColors && { ...prevColors };
    if (nextColors?.[lane.label]) {
      nextColors[label] = nextColors[lane.label];
      delete nextColors[lane.label];
    }
    const save = (state: BoardOptions, colors?: typeof prevColors) => editBoard((o, t) => {
      if (colors) t.optionColors = { ...t.optionColors, [colorId]: colors };
      return { ...o, ...state, added: state.added, laneOrder: state.laneOrder };
    }, name, property);
    void apply(() => ctl.history.write(changes, {
      progress: (p) => setProgress(`Renaming lane · ${Math.floor(p.done / p.total * 100)}%`),
      finish: () => {
        save(next, nextColors);
        return {
          undo: () => save(previous, prevColors), redo: () => save(next, nextColors),
          bytes: 2 * (JSON.stringify(previous).length + JSON.stringify(next).length),
        };
      },
    }), `Renamed ${lane.label} to ${label}`);
  };

  const setLimit = async (lane: Lane) => {
    const value = await app.ui.prompt({ title: `Work-in-progress limit for ${lane.label}`, value: String(options().limits?.[lane.key] ?? ''),
      placeholder: 'Leave empty for no limit', confirmLabel: 'Save limit' });
    if (value === null) return;
    const limit = Number(value);
    if (value.trim() && (!Number.isSafeInteger(limit) || limit < 1)) {
      app.ui.notice('Enter a whole number greater than zero', { kind: 'error' });
      return;
    }
    editBoard((o) => {
      const limits = { ...o.limits };
      if (limit) limits[lane.key] = limit;
      else delete limits[lane.key];
      return { ...o, limits };
    });
  };

  const menuAt = (el: HTMLElement, items: MenuItem[]) => {
    const r = el.getBoundingClientRect();
    app.ui.menu(items, { x: r.left, y: r.bottom });
  };
  const laneMenu = (el: HTMLElement, lane: Lane) => {
    const index = visibleKeys().indexOf(lane.key);
    const previous = visibleKeys()[index - 1];
    const next = visibleKeys()[index + 1];
    menuAt(el, [
      { label: collapsed().has(lane.key) ? 'Expand lane' : 'Collapse lane', icon: 'panel-left', onClick: () => updateList('collapsed', lane.key) },
      { label: 'Hide lane', icon: 'eye-off', onClick: () => { updateList('hidden', lane.key); board.focus({ preventScroll: true }); } },
      { type: 'separator' },
      { label: 'Move lane left', icon: 'arrow-left', disabled: !previous, onClick: () => reorderLane(lane.key, previous, false) },
      { label: 'Move lane right', icon: 'arrow-right', disabled: !next, onClick: () => reorderLane(lane.key, next, true) },
      { type: 'separator' },
      { label: 'Rename lane…', icon: 'pencil', disabled: !canAdd() || lane.value === null, onClick: () => void rename(lane) },
      { label: 'Work-in-progress limit…', icon: 'hash', onClick: () => void setLimit(lane) },
    ]);
  };

  let board!: HTMLDivElement;
  let shell!: HTMLDivElement;
  let ghost: HTMLDivElement | undefined;
  let preview: HTMLElement | undefined;
  let previewOffset = { x: 0, y: 0 };
  let gapHeight = 0;
  let previewWidth = 0;
  let canceledPointer = false;
  let stopPointer: (() => void) | undefined;
  let focusFrame = 0;
  const [pendingFocus, setPendingFocus] = createSignal<{ lane: string; path: string; previous?: LayoutProps['result'] } | null>(null);
  const [scrollX, setScrollX] = createSignal(0);
  const [viewport, setViewport] = createSignal({ width: 0, height: 0 }, { equals: (a, b) => a.width === b.width && a.height === b.height });
  const [metrics, setMetrics] = createSignal<Metrics>({ lane: 272, closed: 48, gap: 12, inset: 24, base: 48, field: 24, cover: 108, cardGap: 8 });
  const pitch = createMemo(() => {
    const m = metrics();
    return m.base + Math.ceil(fields().length / 3) * m.field + m.cardGap;
  });
  const dragGap = () => gapHeight || pitch();
  const offsets = createMemo(() => {
    const m = metrics();
    const closed = collapsed();
    const left = [m.inset];
    for (const key of visibleKeys()) left.push(left.at(-1)! + (closed.has(key) ? m.closed : m.lane) + m.gap);
    return left;
  });
  const positions = createMemo(() => new Map(visibleKeys().map((key, i) => [key, i])));
  const laneAt = (x: number) => {
    const points = offsets();
    let lo = 0;
    let hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid + 1] <= x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const visible = createMemo(() => {
    const from = Math.max(0, laneAt(scrollX()) - 1);
    const to = Math.min(visibleKeys().length, laneAt(scrollX() + viewport().width) + 2);
    return visibleKeys().slice(from, to);
  }, undefined, { equals: sameList });
  const revealLane = (key: string) => {
    const i = positions().get(key);
    if (i === undefined || !board) return;
    const start = offsets()[i] - metrics().inset;
    const end = offsets()[i + 1] - metrics().gap + metrics().inset;
    if (start < board.scrollLeft) board.scrollLeft = start;
    else if (end > board.scrollLeft + board.clientWidth) board.scrollLeft = end - board.clientWidth;
    setScrollX(board.scrollLeft);
  };
  const revealSlot = (key: string, index: number) => {
    const part = laneParts.get(key);
    const body = part?.body;
    if (!part || !body) return;
    const geometry = part.geometry();
    const top = geometry.top(index);
    const end = drop()?.lane === key && drop()?.index === index ? top + dragGap() : geometry.top(Math.min(index + 1, part.cards().length));
    if (top < body.scrollTop) body.scrollTop = top;
    else if (end > body.scrollTop + body.clientHeight) body.scrollTop = end - body.clientHeight;
    body.dispatchEvent(new Event('scroll'));
  };
  const measure = () => {
    if (!board) return;
    const css = getComputedStyle(board);
    const read = (key: string) => parseFloat(css.getPropertyValue(key));
    setMetrics({
      lane: read('--db-lane-width'), closed: read('--db-lane-closed-width'), gap: read('--space-3'),
      inset: read('--space-4'), base: read('--db-board-card-base'), field: read('--db-board-field-height'),
      cover: read('--db-board-cover-height'), cardGap: read('--space-2'),
    });
    setViewport({ width: board.clientWidth, height: board.clientHeight });
  };
  createEffect(on(compact, () => { if (board) measure(); }, { defer: true }));
  createEffect(on(groupId, () => {
    stopPointer?.();
    setDrag(null);
    setDrop(null);
    setSelection(new Set<string>());
    anchor = undefined;
  }, { defer: true }));
  createEffect(() => {
    const pending = pendingFocus();
    if (!pending || props.result === pending.previous) return;
    setPendingFocus(null);
    cancelAnimationFrame(focusFrame);
    focusFrame = requestAnimationFrame(() => {
      if (visibleKeys().includes(pending.lane) && rowsIn(pending.lane).some((r) => r.path === pending.path)) focusCard(pending.lane, pending.path);
      else if (board.contains(document.activeElement)) laneParts.get(pending.lane)?.head?.focus({ preventScroll: true });
    });
  });
  onCleanup(() => {
    stopPointer?.();
    cancelAnimationFrame(focusFrame);
  });

  const selectCard = (lane: string, row: ResultRow, extend: boolean) => {
    const next = new Set(selection());
    if (extend && anchor) {
      const columns = visibleKeys();
      const a = columns.indexOf(anchor.lane);
      const b = columns.indexOf(lane);
      if (a >= 0 && b >= 0) {
        const first = a <= b ? anchor.path : row.path;
        const last = a <= b ? row.path : anchor.path;
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) {
          const rows = rowsIn(columns[i]);
          const start = i === Math.min(a, b) ? rows.findIndex((r) => r.path === first) : 0;
          const end = i === Math.max(a, b) ? rows.findIndex((r) => r.path === last) : rows.length - 1;
          if (start < 0 || end < 0) continue;
          for (let j = Math.min(start, end); j <= Math.max(start, end); j++) next.add(rows[j].path);
        }
      }
      next.add(row.path);
    } else {
      if (!next.delete(row.path)) next.add(row.path);
      anchor = { lane, path: row.path };
    }
    setSelection(next);
  };
  const toLift = (lane: string, row: ResultRow, keyboard: boolean): Extract<Drag, { kind: 'card' }> => {
    const selected = selection();
    const rows = selected.has(row.path) ? visibleKeys().flatMap((key) => rowsIn(key).filter((r) => selected.has(r.path))) : [row];
    return { kind: 'card', lane, rows, index: rowsIn(lane).indexOf(row), paths: new Set(rows.map((r) => r.path)), keyboard, label: boardTitle(props, row) };
  };
  const showsGap = (moving: Drag | null, target: Drop | null) => moving?.kind === 'card' && target && manual() &&
    (moving.keyboard || moving.lane !== target.lane || moving.paths.size > 1 || (target.index !== moving.index && target.index !== moving.index + 1));
  const describe = (target: Drop) => {
    const lane = lanes().get(target.lane);
    const number = Math.min(rowsIn(target.lane).length + 1, target.index + 1);
    announce(manual() && !collapsed().has(target.lane) ? `${lane?.label}, position ${number}` : lane?.label ?? '');
  };
  const finish = (moving: Drag, target: Drop | null) => {
    batch(() => { setDrag(null); setDrop(null); });
    preview = undefined;
    ghost = undefined;
    gapHeight = 0;
    if (!target) {
      announce('Move canceled');
      return;
    }
    if (moving.kind === 'lane') reorderLane(moving.lane, target.lane, target.index > 0);
    else moveCards(moving, target);
  };
  const resolvePointer = (p: Point, moving: Drag, scroll: boolean) => {
    const rect = board.getBoundingClientRect();
    if (p.x < rect.left || p.x > rect.right || p.y < rect.top || p.y > rect.bottom) return { target: null, scrolling: false };
    const left = board.scrollLeft;
    const x = p.x - rect.left + left;
    const i = laneAt(x);
    const key = visibleKeys()[i];
    const side = scroll ? edgeStep(p.x, rect.left, rect.right) : 0;
    let vertical: HTMLDivElement | undefined;
    let step = 0;
    let slotPoint: Point | undefined;
    let target: Drop | null = null;
    if (key) {
      const closed = collapsed().has(key);
      if (moving.kind === 'lane') {
        target = { lane: key, index: Number(x > offsets()[i] + (closed ? metrics().closed : metrics().lane) / 2) };
      } else if (key === moving.lane ? manual() : canCross()) {
        const part = laneParts.get(key);
        vertical = part?.body;
        const region = vertical?.getBoundingClientRect();
        const cards = part?.cards() ?? NO_ROWS;
        if (part && region && vertical && p.y >= region.top) {
          const y = p.y - region.top + vertical.scrollTop - metrics().cardGap;
          const geometry = part.geometry();
          const active = drop();
          const prior = active?.lane === key && showsGap(moving, active) ? active.index : undefined;
          const gapTop = prior === undefined ? Infinity : geometry.top(prior);
          const adjusted = y < gapTop ? y : y - dragGap();
          const slot = Math.max(0, Math.min(cards.length, geometry.at(adjusted)));
          const index = prior !== undefined && y >= gapTop && y < gapTop + dragGap() ? prior
            : slot < cards.length && adjusted > (geometry.top(slot) + geometry.top(slot + 1)) / 2 ? slot + 1 : slot;
          target = { lane: key, index };
          const top = region.top + metrics().cardGap + geometry.top(index) - vertical.scrollTop;
          if (showsGap(moving, target) && top >= region.top && top < region.bottom) {
            slotPoint = { x: region.left + metrics().cardGap + (region.width - 2 * metrics().cardGap - previewWidth) / 2, y: top };
          }
          step = scroll ? edgeStep(p.y, region.top, region.bottom) : 0;
        } else target = { lane: key, index: closed ? cards.length : 0 };
      }
    }
    const prevTop = vertical?.scrollTop ?? 0;
    if (side) {
      board.scrollLeft += side;
      setScrollX(board.scrollLeft);
    }
    if (step && vertical) vertical.scrollTop += step;
    return { target, slotPoint, scrolling: left !== board.scrollLeft || prevTop !== (vertical?.scrollTop ?? 0) };
  };
  const startPointer = (event: PointerEvent, lift: () => Drag) => {
    if (!canSaveBoard() || busy() || drag() || stopPointer || event.button !== 0 || !event.isPrimary) return;
    let moving: Drag | undefined;
    const card = (event.target as HTMLElement).closest<HTMLElement>('.db-board-card-content');
    let ghostX: number | undefined;
    let ghostY: number | undefined;
    const placeGhost = (p: Point, slot?: Point) => {
      const x = slot?.x ?? p.x - previewOffset.x;
      const y = slot?.y ?? p.y - previewOffset.y;
      if (!ghost || (x === ghostX && y === ghostY)) return;
      ghostX = x;
      ghostY = y;
      ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    };
    stopPointer = trackBoardPointer(event, {
      start: (origin) => {
        moving = lift();
        if (card) {
          const rect = card.getBoundingClientRect();
          gapHeight = rect.height + metrics().cardGap;
          previewWidth = rect.width;
          preview = card.cloneNode(true) as HTMLElement;
          preview.removeAttribute('data-board-card');
          preview.removeAttribute('tabindex');
          preview.style.width = `${rect.width}px`;
          preview.style.height = `${rect.height}px`;
          previewOffset = { x: origin.x - rect.left, y: origin.y - rect.top };
        } else previewOffset = { x: 0, y: 0 };
        setDrag(moving);
        placeGhost(origin);
        announce(`Picked up ${moving.label}`);
      },
      move: (p) => {
        if (!moving) return false;
        const result = resolvePointer(p, moving, true);
        placeGhost(p, result.slotPoint);
        setDrop(result.target);
        return result.scrolling;
      },
      drop: (p) => {
        stopPointer = undefined;
        if (moving) finish(moving, resolvePointer(p, moving, false).target);
      },
      cancel: () => {
        stopPointer = undefined;
        if (moving) {
          canceledPointer = true;
          finish(moving, null);
        }
      },
    });
  };

  const navigate = (e: KeyboardEvent, lane: string, row: ResultRow) => {
    if (e.defaultPrevented) return false;
    if (e.key === ' ' && !drag() && !busy() && canSaveBoard() && (manual() || canCross())) {
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        selectCard(lane, row, e.shiftKey);
        return true;
      }
      const moving = toLift(lane, row, true);
      gapHeight = (e.currentTarget as HTMLElement | null)?.closest<HTMLElement>('.db-board-card-content')?.offsetHeight ?? 0;
      if (gapHeight) gapHeight += metrics().cardGap;
      batch(() => { setDrag(moving); setDrop({ lane, index: moving.index }); });
      board.focus({ preventScroll: true });
      announce(`Picked up ${moving.rows.length === 1 ? moving.label : `${moving.rows.length} cards`}. Use the arrow keys to move, Enter to drop or Escape to cancel.`);
      return true;
    }
    const moving = drag();
    const directional = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key);
    if (moving?.kind === 'card' && moving.keyboard && e.key === 'Enter') {
      keyboardDrop(e);
      return true;
    }
    if (moving?.kind === 'card' && moving.keyboard && directional) {
      e.preventDefault();
      e.stopPropagation();
      const position = drop();
      if (!position) return true;
      const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      const delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
      if (!horizontal && !manual()) return true;
      if (horizontal && !canCross()) {
        announce('Cards cannot change this group property');
        return true;
      }
      const next = horizontal ? visibleKeys()[(positions().get(position.lane) ?? 0) + delta] ?? position.lane : position.lane;
      const rows = rowsIn(next);
      let slot = Math.max(0, Math.min(rows.length, position.index + (horizontal ? 0 : delta)));
      if (!horizontal) {
        while (slot > 0 && slot < rows.length && moving.paths.has(rows[delta > 0 ? slot - 1 : slot]?.path)) slot += delta;
      }
      const target = { lane: next, index: collapsed().has(next) ? rows.length : slot };
      revealLane(next);
      setDrop(target);
      revealSlot(next, target.index);
      describe(target);
      return true;
    }
    if (directional && !moving) {
      e.preventDefault();
      const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
      const delta = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1;
      const rows = rowsIn(lane);
      const index = rows.indexOf(row);
      const to = vertical ? lane : visibleKeys()[(positions().get(lane) ?? 0) + delta] ?? lane;
      const target = rowsIn(to);
      const r = target[Math.max(0, Math.min(target.length - 1, index + (vertical ? delta : 0)))];
      if (r && !collapsed().has(to)) focusCard(to, r.path);
      else {
        revealLane(to);
        laneParts.get(to)?.head?.focus({ preventScroll: true });
      }
      return true;
    }
    return false;
  };
  const cancelKeyboardDrag = () => {
    const moving = drag();
    if (moving?.kind === 'card' && moving.keyboard) finish(moving, null);
  };
  onMount(() => {
    window.addEventListener('blur', cancelKeyboardDrag);
    onCleanup(() => window.removeEventListener('blur', cancelKeyboardDrag));
  });
  const keyboardDrop = (e: KeyboardEvent) => {
    if (e.defaultPrevented) return;
    const moving = drag();
    if (moving?.kind !== 'card' || !moving.keyboard) return;
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(moving, e.key === 'Enter' ? drop() : null);
      if (e.key === 'Escape') focusCard(moving.lane, moving.rows[0].path);
    } else if (e.target === board && e.key.startsWith('Arrow')) {
      navigate(e, moving.lane, moving.rows[0]);
    }
  };

  const Lane = (p: { id: string }) => {
    const lane = () => lanes().get(p.id)!;
    const closed = createMemo(() => collapsed().has(p.id));
    const position = () => positions().get(p.id) ?? 0;
    const group = createMemo(() => lane()?.group);
    const order = createMemo(() => manual() ? options().cardOrder?.[p.id] : undefined);
    const rows = createMemo(() => {
      const source = group()?.rows ?? NO_ROWS;
      return orderedCards(source, order());
    });
    const cards = createMemo(() => matching(rows()));
    const geometry = createMemo(() => {
      const property = image();
      return cardGeometry(cards(), pitch(), metrics().cover, property ? (row) => !isEmptyValue(coverValue(props, row, property)) : undefined);
    });
    const count = () => rows().length;
    const limit = () => {
      const n = options().limits?.[p.id];
      return Number.isSafeInteger(n) && n! > 0 ? n : undefined;
    };
    const over = createMemo(() => drop()?.lane === p.id ? drop() : null);
    const insertion = () => showsGap(drag(), over()) ? over()?.index : undefined;
    const [top, setTop] = createSignal(0);
    const [height, setHeight] = createSignal(0);
    const virtualY = (y: number) => insertion() !== undefined && y > geometry().top(insertion()!) ?
      Math.max(geometry().top(insertion()!), y - dragGap()) : y;
    const first = createMemo(() => Math.max(0, Math.min(cards().length, geometry().at(virtualY(top())) - 1)));
    const windowed = createMemo(() => {
      const end = Math.min(cards().length, geometry().at(virtualY(top() + height())) + 2);
      return cards().slice(first(), end).map((row) => row.path);
    }, undefined, { equals: sameList });
    const part: NonNullable<ReturnType<typeof laneParts.get>> = { cards, geometry };
    laneParts.set(p.id, part);
    onCleanup(() => laneParts.delete(p.id));
    const LaneBody = () => {
      let body!: HTMLDivElement;
      let frame = 0;
      onMount(() => {
        part.body = body;
        const observer = new ResizeObserver(() => setHeight(body.clientHeight));
        observer.observe(body);
        setHeight(body.clientHeight);
        onCleanup(() => {
          part.body = undefined;
          observer.disconnect();
          cancelAnimationFrame(frame);
        });
      });
      return (
        <div ref={body} class="db-lane-body" onScroll={(e) => {
          if (document.activeElement instanceof HTMLElement && body.contains(document.activeElement) && drag()?.keyboard) {
            board.focus({ preventScroll: true });
          }
          if (!e.isTrusted) { setTop(body.scrollTop); return; }
          if (!frame) frame = requestAnimationFrame(() => { frame = 0; setTop(body.scrollTop); });
        }}>
          <Show when={cards().length} fallback={<div class="db-lane-empty">{rows().length ? 'No matching cards' : 'No cards yet'}</div>}>
            <div class="db-lane-track" role="list" aria-label={label()}
              style={{ height: `${geometry().top(cards().length) + (insertion() === undefined ? 0 : dragGap())}px`, '--db-board-drag-gap': `${dragGap()}px` }}>
              <For each={windowed()}>{(path, i) => {
                const index = () => first() + i();
                const row = createMemo(() => cards()[index()]);
                return (
                  <div class="db-lane-card" role="listitem" aria-setsize={cards().length} aria-posinset={index() + 1} classList={{
                    'is-dragging': drag()?.kind === 'card' && (drag() as Extract<Drag, { kind: 'card' }>).paths.has(path),
                    'is-shifted': insertion() !== undefined && index() >= insertion()!,
                  }} style={{ top: `${geometry().top(index())}px`, height: `${geometry().top(index() + 1) - geometry().top(index()) - metrics().cardGap}px` }}>
                    <BoardCard layout={props} row={row()} infos={fields()} image={geometry().cover(index()) ? image() : ''} instructions={instructions} selected={isSelected(path)}
                      canLift={canSaveBoard() && (manual() || canCross())} onSelect={(extend) => selectCard(p.id, row(), extend)}
                      onPointer={(e) => startPointer(e, () => toLift(p.id, row(), false))} onKey={(e) => navigate(e, p.id, row())} />
                  </div>
                );
              }}</For>
              <Show when={insertion() !== undefined}>
                <div class="db-lane-insertion" style={{ top: `${geometry().top(insertion()!)}px`, height: `${dragGap() - metrics().cardGap}px` }} aria-hidden="true" />
              </Show>
            </div>
          </Show>
          <Show when={!cards().length && insertion() !== undefined}><div class="db-lane-insertion is-empty" style={{ height: `${dragGap() - metrics().cardGap}px` }} aria-hidden="true" /></Show>
        </div>
      );
    };

    const exceeded = () => limit() !== undefined && count() > limit()!;
    const countLabel = () => `${count()} ${count() === 1 ? 'card' : 'cards'}${limit() ? `, limit ${limit()}${exceeded() ? ', limit exceeded' : ''}` : ''}`;
    const label = () => lane()?.label ?? '';
    return (
      <section class="db-lane" data-lane={p.id} classList={{
        'is-collapsed': closed(), 'is-exceeded': exceeded(), 'is-over': !!over() && drag()?.kind === 'card',
        'is-lane-before': drag()?.kind === 'lane' && over()?.index === 0 && drag()?.lane !== p.id,
        'is-lane-after': drag()?.kind === 'lane' && over()?.index === 1 && drag()?.lane !== p.id,
      }} style={{ left: `${offsets()[position()]}px` }} aria-label={label()}>
        <header class="db-lane-head" onPointerDown={(e) => {
          if (!(e.target as HTMLElement).closest('button') || (e.target as HTMLElement).closest('.db-lane-grip')) {
            startPointer(e, () => ({ kind: 'lane', lane: p.id, label: label(), keyboard: false }));
          }
        }}>
          <div class="db-lane-heading">
            <Show when={!closed() && canSaveBoard()}>
              <span class="db-lane-grip" title="Drag lane to reorder" aria-hidden="true"><Icon name="grip-vertical" size={14} /></span>
            </Show>
            <button ref={(el) => { part.head = el; }} type="button" class="db-lane-toggle" disabled={!canSaveBoard()} aria-expanded={!closed()}
              aria-label={`${closed() ? 'Expand' : 'Collapse'} ${label()}`} onClick={() => updateList('collapsed', p.id)}>
              <Show when={['select', 'multiselect', 'tags'].includes(groupType()) && lane()?.value !== null && !closed()}
                fallback={<span class="db-group-label" title={label()}><Show when={lane()?.value instanceof Date} fallback={label()}>
                  <DateText app={app} value={lane()?.value} withTime={groupType() === 'datetime'} />
                </Show></span>}>
                <Chip label={label()} color={tesseraOptions(ctl.view()).optionColors?.[groupId()]?.[label()] ?? tesseraOptions(ctl.view()).optionColors?.[kind().name]?.[label()] ?? hashColor(label())} />
              </Show>
            </button>
            <span class="db-lane-counts" title={countLabel()}>
              <span class="db-lane-count">
                <Show when={filter.matches()}>{cards().length} of </Show>{count()}
                <span class="db-board-sr"> {count() === 1 ? 'card' : 'cards'}</span>
              </span>
              <Show when={limit()}><span class="db-lane-limit" classList={{ 'is-exceeded': exceeded() }}>
                <Show when={exceeded()}><Icon name="triangle-alert" size={12} /><span class="db-board-sr">Over </span></Show>
                <span>Limit {limit()}</span>
              </span></Show>
            </span>
            <Show when={!closed() && canAdd() && lane()?.value !== null}>
              <button type="button" class="db-icon-btn db-lane-rename" aria-label={`Rename ${label()}`} title="Rename lane"
                onClick={() => void rename(lane())}><Icon name="pencil" size={12} /></button>
            </Show>
            <Show when={canSaveBoard()}>
              <button type="button" class="db-icon-btn db-lane-menu" aria-label={`Options for ${label()}`} aria-haspopup="menu" onClick={(e) => laneMenu(e.currentTarget, lane())}>
                <Icon name="ellipsis" size={16} />
              </button>
            </Show>
          </div>
          <Show when={!closed()}>
            <For each={summaries()}>{(info) => (
              <Show when={group()?.summaries[info.index]}>{(summary) => (
                <div class="db-lane-calc">
                  <span class="db-calc-label">{info.col.label} {calcShortLabel(summary().name)}</span>
                  <span class="db-calc-value">{summaryText(summary(), info, app)}</span>
                </div>
              )}</Show>
            )}</For>
          </Show>
        </header>
        <Show when={!closed()}>
          <LaneBody />
          <Show when={canCross() && ctl.writable()}>
            <button type="button" class="db-btn is-ghost db-lane-add" aria-label={`New page in ${label()}`} onClick={() => newIn(lane())}>
              <Icon name="plus" size={14} /> New
            </button>
          </Show>
        </Show>
      </section>
    );
  };

  const BoardWindow = () => {
    let frame = 0;
    onMount(() => {
      const observer = new ResizeObserver(measure);
      observer.observe(board);
      measure();
      onCleanup(() => { observer.disconnect(); cancelAnimationFrame(frame); });
    });
    const limit = () => offsets().at(-1) ?? metrics().inset;
    const showAdd = () => canAdd() && scrollX() + viewport().width + metrics().lane >= limit();
    const width = () => limit() + (canAdd() ? metrics().lane : 0) + metrics().inset;
    return (
      <div class="db-board-viewport" classList={{ 'has-left-overflow': scrollX() > 0, 'has-right-overflow': width() > scrollX() + viewport().width + 1 }}>
        <div ref={board} class="db-board" classList={{ 'is-embed': props.embed }}
          tabIndex={0} role="region" aria-label="Board groups" aria-describedby={canSaveBoard() ? instructions : undefined}
          onFocusOut={(e) => { if (!board.contains(e.relatedTarget as Node | null)) cancelKeyboardDrag(); }}
          onScroll={() => {
            if (!frame) frame = requestAnimationFrame(() => { frame = 0; setScrollX(board.scrollLeft); });
          }}
          onKeyDown={(e) => {
            keyboardDrop(e);
            if (e.defaultPrevented || e.target !== board || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
            e.preventDefault();
            board.scrollLeft = e.key === 'Home' ? 0 : e.key === 'End' ? board.scrollWidth
              : board.scrollLeft + (e.key === 'ArrowLeft' ? -1 : 1) * board.clientWidth;
          }}>
          <div class="db-board-track" style={{ width: `${width()}px` }}>
            <For each={visible()}>{(key) => <Lane id={key} />}</For>
            <Show when={showAdd()}>
              <div class="db-board-add-lane" style={{ left: `${limit()}px` }}>
                <Show when={adding()} fallback={
                  <button type="button" class="db-btn is-ghost" onClick={() => setAdding(true)}><Icon name="plus" size={14} /> Add lane</button>
                }>
                  <form onSubmit={(e) => {
                    e.preventDefault();
                    addLane((e.currentTarget.elements.namedItem('lane') as HTMLInputElement).value);
                  }} onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    e.stopPropagation();
                    setAdding(false);
                    queueMicrotask(() => shell.querySelector<HTMLButtonElement>('.db-board-add-lane button')?.focus());
                  }}>
                    <input ref={(el) => queueMicrotask(() => el.focus())} class="db-input" name="lane" aria-label="Lane name" placeholder="Lane name" required />
                    <button type="submit" class="db-btn">Add</button>
                  </form>
                </Show>
              </div>
            </Show>
            <Show when={!visibleKeys().length}>
              <div class="db-board-all-hidden">
                {canSaveBoard() ? 'All lanes are hidden. Use Board options to show them.' : 'All lanes are hidden. Edit the code block to show them.'}
              </div>
            </Show>
          </div>
        </div>
      </div>
    );
  };

  return (
    <Show when={groupId()} fallback={
      <div class="db-state">
        <Icon name="kanban" size={28} class="db-state-icon" />
        <div class="db-state-title">Choose how to group the board</div>
        <div class="db-state-text">Each value of the group property gets a lane.</div>
        <div class="db-state-actions">
          <For each={suggestions()}>{(i) => (
            <button type="button" class="db-btn" onClick={() => ctl.editView((v) => (v.groupBy = { property: i.col.id, direction: 'ASC' }))}>
              Group by {i.col.label}
            </button>
          )}</For>
        </div>
        <Show when={!suggestions().length}><div class="db-state-text">Choose a property from the Group menu.</div></Show>
      </div>
    }>
      <div ref={shell} class="db-board-shell" classList={{ 'is-compact': compact(), 'is-moving': !!drag() }}
        on:pointerdown={(e) => { if (e.isPrimary && e.button === 0) canceledPointer = false; }}
        on:click={(e: MouseEvent) => {
          if (!canceledPointer || !e.detail) return;
          canceledPointer = false;
          e.preventDefault();
          e.stopPropagation();
        }}>
        <div id={instructions} class="db-board-sr">Press Space to pick up a card. Use the arrow keys to move it, Enter to drop or Escape to cancel.</div>
        <div class="db-board-sr" role="status" aria-live="polite" aria-atomic="true">{announcement()}</div>
        <Show when={props.toolbar()} keyed>{(mount) => <Portal mount={mount}>
          <div class="db-board-tools" role="group" aria-label="Board tools">
            <button type="button" class="db-btn is-ghost db-board-options" aria-haspopup="menu" disabled={!canSaveBoard()} title={canSaveBoard() ? 'Board options' : 'Edit board options in the code block source'} onClick={(e) => menuAt(e.currentTarget, [
              { label: 'Manual', checked: manual(), disabled: !canSaveBoard(), onClick: () => editBoard((o) => ({ ...o, sort: 'manual' })) },
              { label: 'View sort', checked: !manual(), disabled: !canSaveBoard(), onClick: () => editBoard((o) => ({ ...o, sort: 'view' })) },
              { type: 'separator' },
              { label: 'Comfortable cards', checked: !compact(), disabled: !canSaveBoard(), onClick: () => editBoard((o) => ({ ...o, size: 'comfortable' })) },
              { label: 'Compact cards', checked: compact(), disabled: !canSaveBoard(), onClick: () => editBoard((o) => ({ ...o, size: 'compact' })) },
              { type: 'separator' },
              {
                label: 'Show hidden lanes', icon: 'eye', disabled: !hidden().size || !canSaveBoard(),
                submenu: keys().filter((key) => hidden().has(key)).map((key) => ({ label: lanes().get(key)!.label, onClick: () => updateList('hidden', key) })),
              },
            ])} aria-label="Board options">
              <Icon name="settings" size={15} />
            </button>
            <BoardFilter layout={props} filter={filter} compact />
            <Show when={selection().size}>
              <button type="button" class="db-btn is-ghost db-board-selection" title="Clear card selection" onClick={() => { setSelection(new Set<string>()); anchor = undefined; }}>
                {selection().size} selected <Icon name="x" size={12} />
              </button>
            </Show>
            <Show when={progress() || filter.working()}><span class="db-board-progress" role="status">{progress() || 'Filtering cards…'}</span></Show>
          </div>
        </Portal>}</Show>
        <Show when={props.result.rows.length} fallback={<props.emptyState />}>
          <BoardWindow />
        </Show>
        <Show when={drag() && !drag()?.keyboard}>
          <div ref={(el) => { ghost = el; if (preview) el.prepend(preview); }} inert class="db-board-ghost"
            classList={{ 'has-preview': !!preview }} aria-hidden="true">
            <Show when={!preview}><Icon name="kanban" size={16} /><span>{drag()?.label}</span></Show>
            <Show when={drag()?.kind === 'card' && (drag() as Extract<Drag, { kind: 'card' }>).paths.size > 1}>
              <span class="db-board-ghost-count">{(drag() as Extract<Drag, { kind: 'card' }>).paths.size}</span>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}
