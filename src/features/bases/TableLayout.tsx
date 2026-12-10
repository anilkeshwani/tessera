import { DateText } from '@/editor/properties/DateField';
import { batch, createEffect, createMemo, createRenderEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { hideTooltip, Icon, showTooltip } from '@/ui/primitives';
import { deletePaths } from '@/features/core/fileActions';
import { CellValue, Chip, FileNameCell } from './cell';
import { toStr, type Column, type ResultGroup, type ResultRow, type SummaryResult } from './engine';
import { CellEditor, isEditable, parseForType, rawText, rawValue } from './editors';
import { HeaderMenu } from './HeaderMenu';
import { BulkEditPopover } from './panels';
import { columnInfos, summaryText, type ColumnInfo, type LayoutProps } from './layout';
import { calcShortLabel, calcsFor, columnWidths, editTessera, rowHeightOf, sameProperty, setCalculation, tesseraOptions, TYPE_ICONS } from './viewOptions';
import type { CellChange } from './editHistory';
import { openRow, rowHotkeys, rowOpenTarget } from './rowOpen';
import { createGroupDrag } from './GroupDrag';
import { createFocusWithin, keyedList } from './keyed';

const GUTTER = 34;
const HEAD_H = 34;
const FOOT_H = 34;
const NEW_ROW_H = 34;
const GROUP_H = 42;
const MIN_W = 72;
const GRIP_W = 24;
const TOUCH_GRIP_W = 40;

function defaultWidth(info: ColumnInfo): number {
  if (info.index === 0) return 280;
  switch (info.type) {
    case 'checkbox': return 130;
    case 'number': return 130;
    case 'date': return 150;
    case 'datetime': return 190;
    default: return 190;
  }
}

type Item = { kind: 'group'; group: ResultGroup; collapsed: boolean } | { kind: 'row'; row: ResultRow; group?: ResultGroup };
type RowItem = Extract<Item, { kind: 'row' }>;
type GroupItem = Extract<Item, { kind: 'group' }>;
type CellPos = { path: string; col: string };

const sameRange = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start === b.start && a.end === b.end;
const itemKey = (it: Item) => it.kind === 'row' ? `row:${it.row.path}` : `group:${it.group.key === null ? 'none' : `value:${it.group.label}`}`;
// A type change swaps the cell's renderer, so it gets a new cell.
const colKey = (info: ColumnInfo) => `${info.type}:${info.col.id}`;

/**
 * Spreadsheet-style table. One scroller holds a sticky header, a sticky first column and a body
 * that renders only the rows and columns in view, so 10,000 rows cost the same as 40.
 */
export function TableLayout(props: LayoutProps) {
  let scroller!: HTMLDivElement;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [scrollLeft, setScrollLeft] = createSignal(0);
  const [viewH, setViewH] = createSignal(600);
  const [viewW, setViewW] = createSignal(1000);
  const [focus, setFocus] = createSignal<CellPos | null>(null);
  const [anchor, setAnchor] = createSignal<CellPos | null>(null);
  const [editing, setEditing] = createSignal<(CellPos & { initial?: string }) | null>(null);
  const [selected, setSelected] = createSignal<Set<string>>(new Set());
  const [dragWidth, setDragWidth] = createSignal<{ id: string; w: number } | null>(null);
  const [dragCol, setDragCol] = createSignal<string | null>(null);
  const [dropBefore, setDropBefore] = createSignal<string | null>(null);
  const [headerMenu, setHeaderMenu] = createSignal<{ info: ColumnInfo | null; el: HTMLElement } | null>(null);
  const [bulkEdit, setBulkEdit] = createSignal<HTMLElement | null>(null);
  const [pendingTitle, setPendingTitle] = createSignal<string | null>(null);

  const view = () => props.ctl.view();
  const grouped = createMemo(() => !!props.result.groups);
  const gripWidth = () => props.app.workspace.isMobile() ? TOUCH_GRIP_W : GRIP_W;
  const rowH = () => Math.max(rowHeightOf(view()), grouped() ? gripWidth() : 0);
  const infos = createMemo(() => columnInfos(props));
  const hasTitle = createMemo(() => infos().some((i) => i.type === 'title'));
  const gutter = createMemo(() => {
    const mobile = props.app.workspace.isMobile();
    return GUTTER + (hasTitle() ? 0 : mobile ? 40 : 28) + (grouped() ? gripWidth() : 0);
  });
  const wrapSet = createMemo(() => new Set(tesseraOptions(view()).wrap ?? []));
  const collapsedSet = createMemo(() => new Set(tesseraOptions(view()).collapsed ?? []));

  const widths = createMemo(() => {
    const sizes = columnWidths(view());
    const drag = dragWidth();
    return infos().map((info) => {
      const width = drag?.id === info.col.id ? drag.w : Math.max(MIN_W, sizes[info.col.id] ?? defaultWidth(info));
      return info.index === 0 ? Math.min(width, Math.max(MIN_W, viewW() - gutter() - MIN_W)) : width;
    });
  });
  /** Left edge of each column, measured from the end of the gutter. */
  const lefts = createMemo(() => {
    const w = widths();
    const out = new Array<number>(w.length + 1);
    out[0] = 0;
    for (let i = 0; i < w.length; i++) out[i + 1] = out[i] + w[i];
    return out;
  });
  const totalW = createMemo(() => gutter() + lefts()[widths().length] + 120);

  const items = createMemo<Item[]>(() => {
    const r = props.result;
    if (!r.groups) return r.rows.map((row) => ({ kind: 'row', row }));
    const out: Item[] = [];
    const closed = collapsedSet();
    for (const g of r.groups) {
      const isClosed = closed.has(g.label);
      out.push({ kind: 'group', group: g, collapsed: isClosed });
      if (!isClosed) for (const row of g.rows) out.push({ kind: 'row', row, group: g });
    }
    return out;
  });
  const offsets = createMemo(() => {
    const list = items();
    const out = new Float64Array(list.length + 1);
    const h = rowH();
    for (let i = 0; i < list.length; i++) out[i + 1] = out[i] + (list[i].kind === 'group' ? GROUP_H : h);
    return out;
  });
  const bodyH = () => offsets()[items().length];
  const rowIndex = createMemo(() => {
    const m = new Map<string, number>();
    items().forEach((it, i) => it.kind === 'row' && m.set(it.row.path, i));
    return m;
  });
  const rowPaths = createMemo(() => items().flatMap((it) => (it.kind === 'row' ? [it.row.path] : [])));
  const rowItem = (path: string) => {
    const item = items()[rowIndex().get(path) ?? -1];
    return item?.kind === 'row' ? item : undefined;
  };
  const { bindGroup, Grip, Feedback, rowMenu } = createGroupDrag(props, () => scroller, (source) => {
    const paths = selected();
    if (!paths.has(source.row.path) || paths.size < 2) return { size: 1, rows: () => [source] };
    return {
      size: paths.size,
      *rows() {
        for (const path of paths) {
          const item = rowItem(path);
          if (item?.group) yield { row: item.row, group: item.group };
        }
      },
    };
  }, () => ({ top: HEAD_H, bottom: hasCalcs() ? FOOT_H : 0 }));
  const colIds = createMemo(() => infos().map((i) => i.col.id));

  const range = createMemo(() => {
    const o = offsets();
    const n = items().length;
    if (!n) return { start: 0, end: 0 };
    const y0 = Math.max(0, scrollTop() - HEAD_H);
    const y1 = y0 + viewH();
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (o[mid] <= y0) lo = mid;
      else hi = mid - 1;
    }
    let end = lo;
    while (end < n && o[end] < y1) end++;
    return { start: Math.max(0, lo - 6), end: Math.min(n, end + 6) };
  }, undefined, { equals: sameRange });
  // Rows are keyed by note path and groups by label, so a re-evaluation or a scroll updates the
  // rows that stay in view in place. Rows are placed by index, so while a cell editor holds focus
  // they keep their document order and a re-sort does not move the focused node.
  const bodyFocus = createFocusWithin();
  const visibleSlice = createMemo(() => items().slice(range().start, range().end));
  const visibleIndex = createMemo(() => {
    const start = range().start;
    return new Map(visibleSlice().map((it, i) => [itemKey(it), start + i]));
  });
  const visibleItems = keyedList(visibleSlice, itemKey, bodyFocus.active);
  /** Columns after the first that intersect the viewport, plus a few on each side. */
  const colRange = createMemo(() => {
    const l = lefts();
    const n = widths().length;
    if (n <= 1) return { start: 1, end: n };
    const x0 = scrollLeft();
    const x1 = x0 + viewW();
    let start = 1;
    while (start < n && l[start + 1] < x0) start++;
    let end = start;
    while (end < n && l[end] < x1) end++;
    return { start: Math.max(1, start - 2), end: Math.min(n, end + 2) };
  }, undefined, { equals: sameRange });
  const firstCol = keyedList(() => infos().slice(0, 1), colKey);
  const visibleCols = keyedList(() => infos().slice(colRange().start, colRange().end), colKey);
  const leadSpace = () => lefts()[colRange().start] - lefts()[1];
  const firstW = () => widths()[0] ?? 0;

  onMount(() => {
    const measure = () => {
      setViewH(scroller.clientHeight);
      setViewW(scroller.clientWidth);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        batch(() => {
          setScrollTop(scroller.scrollTop);
          setScrollLeft(scroller.scrollLeft);
        });
      });
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    const onCopy = (e: ClipboardEvent) => {
      if (!scroller.contains(document.activeElement) || editing() || !focus()) return;
      e.preventDefault();
      e.clipboardData?.setData('text/plain', copyText());
    };
    const onPaste = (e: ClipboardEvent) => {
      if (!scroller.contains(document.activeElement) || editing() || !focus()) return;
      const text = e.clipboardData?.getData('text/plain');
      if (text === undefined) return;
      e.preventDefault();
      void paste(text);
    };
    document.addEventListener('copy', onCopy);
    document.addEventListener('paste', onPaste);
    onCleanup(() => {
      ro.disconnect();
      cancelAnimationFrame(raf);
      scroller.removeEventListener('scroll', onScroll);
      document.removeEventListener('copy', onCopy);
      document.removeEventListener('paste', onPaste);
    });
  });

  // Rows come back as new objects after every write, so focus and selection are kept by path and
  // column id. A focused row that leaves the view drops the focus.
  createEffect(
    on(rowIndex, (idx) => {
      const f = focus();
      if (f && !idx.has(f.path)) setFocus(null);
      const sel = selected();
      if ([...sel].some((p) => !idx.has(p))) setSelected(new Set([...sel].filter((p) => idx.has(p))));
      const pending = pendingTitle();
      if (pending && idx.has(pending)) {
        setPendingTitle(null);
        const first = colIds()[0];
        if (first === 'file.name') {
          setFocus({ path: pending, col: first });
          scrollToCell({ path: pending, col: first });
          setEditing({ path: pending, col: first });
        }
      }
    }),
  );

  const cellEl = (p: CellPos) => scroller?.querySelector<HTMLElement>(`[data-path="${CSS.escape(p.path)}"] [data-col="${CSS.escape(p.col)}"]`) ?? null;
  const infoOf = (id: string) => infos().find((i) => i.col.id === id);
  const rowOf = (path: string): ResultRow | undefined => {
    const i = rowIndex().get(path);
    const it = i === undefined ? undefined : items()[i];
    return it?.kind === 'row' ? it.row : undefined;
  };

  const scrollToCell = (p: CellPos) => {
    const i = rowIndex().get(p.path);
    if (i === undefined) return;
    const top = offsets()[i] + HEAD_H;
    const bottom = offsets()[i + 1] + HEAD_H;
    const visTop = scroller.scrollTop + HEAD_H;
    const visBottom = scroller.scrollTop + scroller.clientHeight - FOOT_H;
    if (top < visTop) scroller.scrollTop = top - HEAD_H;
    else if (bottom > visBottom) scroller.scrollTop = bottom - scroller.clientHeight + FOOT_H;
    const c = colIds().indexOf(p.col);
    if (c > 0) {
      const sticky = gutter() + firstW();
      const left = gutter() + lefts()[c];
      const right = gutter() + lefts()[c + 1];
      if (left - sticky < scroller.scrollLeft) scroller.scrollLeft = left - sticky;
      else if (right > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = right - scroller.clientWidth;
    } else if (c === 0) scroller.scrollLeft = 0;
  };

  const moveFocus = (dr: number, dc: number, extend = false) => {
    const f = focus();
    const paths = rowPaths();
    const ids = colIds();
    if (!paths.length || !ids.length) return;
    if (!f) {
      setFocus({ path: paths[0], col: ids[0] });
      setAnchor(null);
      return;
    }
    let r = paths.indexOf(f.path);
    let c = ids.indexOf(f.col);
    c += dc;
    if (c >= ids.length) {
      c = dc > 0 && !extend && Math.abs(dc) === 1 && dr === 0 ? 0 : ids.length - 1;
      if (c === 0) r += 1;
    } else if (c < 0) {
      c = 0;
    }
    r = Math.max(0, Math.min(paths.length - 1, r + dr));
    const next = { path: paths[r], col: ids[c] };
    if (extend) {
      if (!anchor()) setAnchor(f);
    } else setAnchor(null);
    setFocus(next);
    scrollToCell(next);
  };

  /** Row and column index bounds of the selected range, or of the focused cell alone. */
  const rangeBounds = createMemo(() => {
    const f = focus();
    if (!f) return null;
    const a = anchor() ?? f;
    const paths = rowPaths();
    const ids = colIds();
    const r0 = paths.indexOf(a.path);
    const r1 = paths.indexOf(f.path);
    const c0 = ids.indexOf(a.col);
    const c1 = ids.indexOf(f.col);
    if (r0 < 0 || r1 < 0 || c0 < 0 || c1 < 0) return null;
    return { r0: Math.min(r0, r1), r1: Math.max(r0, r1), c0: Math.min(c0, c1), c1: Math.max(c0, c1) };
  });
  const rangePaths = createMemo(() => {
    const b = rangeBounds();
    return b && anchor() ? new Set(rowPaths().slice(b.r0, b.r1 + 1)) : null;
  });
  const inRange = (path: string, colIdx: number) => {
    const b = rangeBounds();
    const set = rangePaths();
    return !!b && !!set && set.has(path) && colIdx >= b.c0 && colIdx <= b.c1;
  };

  const cellCopyText = (row: ResultRow, info: ColumnInfo): string => {
    if (info.type === 'title') return row.file.rec.basename;
    if (info.col.kind === 'note') return rawText(rawValue(row, info.col.name));
    return toStr(row.cells[info.index]);
  };
  const copyText = (): string => {
    const b = rangeBounds();
    if (!b) return '';
    const paths = rowPaths().slice(b.r0, b.r1 + 1);
    const cols = infos().slice(b.c0, b.c1 + 1);
    return paths.map((p) => cols.map((info) => cellCopyText(rowOf(p)!, info).replace(/[\t\n]/g, ' ')).join('\t')).join('\n');
  };

  const paste = async (text: string) => {
    const f = focus();
    if (!f || !props.ctl.writable()) return;
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map((l) => l.split('\t'));
    const paths = rowPaths();
    const ids = colIds();
    const r0 = paths.indexOf(f.path);
    const c0 = ids.indexOf(f.col);
    // A single copied value fills the whole selected range, as in spreadsheets.
    const b = rangeBounds();
    const single = lines.length === 1 && lines[0].length === 1 && b && anchor();
    const rows = single ? b!.r1 - b!.r0 + 1 : lines.length;
    const cols = single ? b!.c1 - b!.c0 + 1 : Math.max(...lines.map((l) => l.length));
    const startR = single ? b!.r0 : r0;
    const startC = single ? b!.c0 : c0;
    let skipped = 0;
    const writes: CellChange[] = [];
    for (let i = 0; i < rows && startR + i < paths.length; i++) {
      const row = rowOf(paths[startR + i]);
      if (!row) continue;
      const values: Record<string, unknown> = {};
      for (let j = 0; j < cols && startC + j < ids.length; j++) {
        const info = infos()[startC + j];
        const t = single ? lines[0][0] : (lines[i]?.[j] ?? '');
        if (info.type === 'title' || !isEditable(info.col, row, info.type)) {
          skipped++;
          continue;
        }
        const v = parseForType(info.type, t);
        if (v === null) skipped++;
        else values[info.col.name] = v;
      }
      if (Object.keys(values).length) writes.push({ path: row.path, values });
    }
    try {
      await props.ctl.history.write(writes);
    } catch (e) {
      props.app.ui.notice(`Could not paste: ${(e as Error).message}`, { kind: 'error' });
    }
    if (skipped) props.app.ui.notice(`${skipped} ${skipped === 1 ? 'cell was' : 'cells were'} read-only or did not fit the property type`);
  };

  const clearRange = async () => {
    const b = rangeBounds();
    if (!b || !props.ctl.writable()) return;
    const paths = rowPaths().slice(b.r0, b.r1 + 1);
    const cols = infos().slice(b.c0, b.c1 + 1);
    await props.ctl.history.write(
      paths.map((p) => {
        const row = rowOf(p)!;
        const values: Record<string, unknown> = {};
        for (const info of cols) if (info.type !== 'title' && isEditable(info.col, row, info.type)) values[info.col.name] = undefined;
        return { path: p, values };
      }),
    ).catch((e: Error) => props.app.ui.notice(`Could not clear: ${e.message}`, { kind: 'error' }));
  };

  const toggleCheckbox = (row: ResultRow, info: ColumnInfo) => {
    const cur = rawValue(row, info.col.name) === true;
    void props.ctl.history.write([{ path: row.path, values: { [info.col.name]: !cur } }]).catch((e: Error) => props.app.ui.notice(`Could not save: ${e.message}`, { kind: 'error' }));
  };

  const startEdit = (p: CellPos, initial?: string) => {
    const row = rowOf(p.path);
    const info = infoOf(p.col);
    if (!row || !info || !props.ctl.writable()) return;
    if (!isEditable(info.col, row, info.type)) return;
    if (info.type === 'checkbox') return toggleCheckbox(row, info);
    scrollToCell(p);
    setEditing({ ...p, initial });
  };

  const finishEdit = (session: ReturnType<typeof editing>, move?: 'right' | 'left' | 'down' | null) => {
    // A save resolves after its write, by which time another editor, even on this cell, may be open.
    if (editing() !== session) return;
    setEditing(null);
    scroller.focus({ preventScroll: true });
    if (move === 'right') moveFocus(0, 1);
    else if (move === 'left') moveFocus(0, -1);
    else if (move === 'down') moveFocus(1, 0);
  };

  const openRowMenu = (path: string, at: MouseEvent | HTMLElement | null) => {
    const pos = at instanceof HTMLElement ? (({ left, bottom }) => ({ x: left, y: bottom }))(at.getBoundingClientRect()) : at;
    const item = rowItem(path);
    if (pos && item) rowMenu(item.row, item.group, pos);
  };
  const keys = rowHotkeys(props.app);
  const peekTip = `Open in side peek (${keys.peek})`;

  const onKeyDown = (e: KeyboardEvent) => {
    if (editing() || e.defaultPrevented) return;
    if ((e.target as HTMLElement).closest('input, textarea, select, button, a')) {
      if (!(e.target as HTMLElement).classList.contains('db-row-check')) return;
    }
    if (!focus() && e.key !== 'Tab' && e.key !== 'Escape' && rowPaths().length) setFocus({ path: rowPaths()[0], col: colIds()[0] });
    const mod = e.metaKey || e.ctrlKey;
    const f = focus();
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); return moveFocus(mod ? 1e9 : 1, 0, e.shiftKey);
      case 'ArrowUp': e.preventDefault(); return moveFocus(mod ? -1e9 : -1, 0, e.shiftKey);
      case 'ArrowRight': e.preventDefault(); return moveFocus(0, mod ? 1e9 : 1, e.shiftKey);
      case 'ArrowLeft': e.preventDefault(); return moveFocus(0, mod ? -1e9 : -1, e.shiftKey);
      case 'Tab':
        if (!f) return;
        e.preventDefault();
        return moveFocus(0, e.shiftKey ? -1 : 1);
      case 'Enter':
        if (!f) return;
        e.preventDefault();
        if (mod) return openRow(props.app, f.path, rowOpenTarget(e), props.peek);
        if (e.shiftKey) return props.peek(f.path);
        return startEdit(f);
      case 'ContextMenu':
      case 'F10':
        if (!f || (e.key === 'F10' && !e.shiftKey)) return;
        e.preventDefault();
        return openRowMenu(f.path, scroller.querySelector<HTMLElement>(`.db-tr[data-path="${CSS.escape(f.path)}"] .db-td.is-focused`));
      case 'Escape':
        if (anchor()) {
          e.preventDefault();
          e.stopPropagation();
          setAnchor(null);
        } else if (selected().size) {
          e.preventDefault();
          e.stopPropagation();
          setSelected(new Set<string>());
        }
        return;
      case 'Backspace':
      case 'Delete':
        if (!f) return;
        e.preventDefault();
        return void clearRange();
      case ' ':
        if (!f) return;
        if (infoOf(f.col)?.type === 'checkbox') {
          e.preventDefault();
          return startEdit(f);
        }
        if (e.shiftKey) {
          e.preventDefault();
          return props.peek(f.path);
        }
    }
    if (f && !mod && !e.altKey && e.key.length === 1) {
      const t = infoOf(f.col)?.type;
      if (t && t !== 'checkbox' && t !== 'date' && t !== 'datetime') {
        e.preventDefault();
        startEdit(f, e.key);
      }
    }
  };

  const onCellDown = (e: MouseEvent, p: CellPos) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('a, button, input, .db-check')) return;
    const f = focus();
    if (e.shiftKey && f) {
      if (!anchor()) setAnchor(f);
      setFocus(p);
    } else {
      setAnchor(null);
      if (f && f.path === p.path && f.col === p.col && !editing()) {
        e.preventDefault();
        scroller.focus({ preventScroll: true });
        startEdit(p);
        return;
      }
      setFocus(p);
    }
    e.preventDefault();
    scroller.focus({ preventScroll: true });
  };

  // ---- columns ----

  const moveColumn = (id: string, before: string | null) => {
    const ids = colIds().filter((x) => x !== id);
    const at = before === null ? ids.length : ids.indexOf(before);
    ids.splice(at < 0 ? ids.length : at, 0, id);
    props.ctl.editView((v) => (v.order = ids));
  };

  const startResize = (info: ColumnInfo, ev: PointerEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    const target = ev.currentTarget as HTMLElement;
    target.setPointerCapture(ev.pointerId);
    const startX = ev.clientX;
    const startW = widths()[info.index];
    const move = (e: PointerEvent) => setDragWidth({ id: info.col.id, w: Math.max(MIN_W, Math.round(startW + e.clientX - startX)) });
    const up = () => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      target.removeEventListener('pointercancel', up);
      const w = dragWidth();
      setDragWidth(null);
      if (w && w.w !== startW) props.ctl.editView((v) => (v.columnSize = { ...columnWidths(v), [info.col.id]: w.w }));
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
    target.addEventListener('pointercancel', up);
  };

  const sortOf = (id: string) => view()?.sort?.find((s) => s.property === id);

  // ---- selection ----

  const allSelected = () => rowPaths().length > 0 && selected().size === rowPaths().length;
  const toggleRow = (path: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });
  const toggleAll = () => setSelected(allSelected() ? new Set<string>() : new Set(rowPaths()));
  const deleteSelected = async () => {
    const paths = [...selected()];
    if (!paths.length) return;
    if (paths.length === 1 || !props.app.settings.store.files.confirmDelete) {
      if (paths.length > 1 && !(await props.app.ui.confirm({ title: `Delete ${paths.length} pages?`, confirmLabel: 'Delete', danger: true }))) return;
    }
    await deletePaths(props.app, paths);
    setSelected(new Set<string>());
  };

  const toggleGroup = (key: string) =>
    props.ctl.editView((v) =>
      editTessera(v, (t) => {
        const s = new Set(t.collapsed ?? []);
        if (s.has(key)) s.delete(key);
        else s.add(key);
        t.collapsed = [...s];
      }),
    );

  const calcMenu = (info: ColumnInfo, e: MouseEvent) => {
    const current = info.col.summary;
    props.app.ui.menu(
      [
        { label: 'None', checked: !current, onClick: () => props.ctl.edit((d) => { const v = d.views[props.ctl.viewIndex()]; if (v) setCalculation(d, v, info.col.id, null); }) },
        { type: 'separator' },
        ...calcsFor(info.type).map((c) => ({
          label: c.label,
          checked: current === c.name,
          onClick: () => props.ctl.edit((d) => { const v = d.views[props.ctl.viewIndex()]; if (v) setCalculation(d, v, info.col.id, c.name); }),
        })),
      ],
      e,
    );
  };

  const newRow = async () => {
    const path = await props.ctl.createNote();
    if (!path) return;
    setPendingTitle(path);
    // A page that does not match the view's filters never shows up here; show it in the peek instead.
    setTimeout(() => {
      if (pendingTitle() === path) {
        setPendingTitle(null);
        props.app.ui.notice('The new page does not match the filters of this view');
        props.peek(path);
      }
    }, 2000);
  };

  // ---- rendering ----

  const sumCell = (s: SummaryResult | undefined, info: ColumnInfo) => (
    <Show when={s && s.value !== null}>
      <span class="db-calc-label">{calcShortLabel(s!.name)}</span>
      <span class="db-calc-value">{summaryText(s, info, props.app)}</span>
    </Show>
  );

  // A cell lives as long as its row's path and its column's id and type; `row` and `info` update in place.
  const Cell = (p: { row: ResultRow; info: ColumnInfo; sticky?: boolean }) => {
    const id = p.info.col.id;
    const pos = { path: p.row.path, col: id };
    const isFocused = () => focus()?.path === p.row.path && focus()?.col === id;
    const isEditing = () => editing()?.path === p.row.path && editing()?.col === id;
    const editable = () => props.ctl.writable() && isEditable(p.info.col, p.row, p.info.type);
    let el!: HTMLDivElement;
    const t = p.info.type;
    // Keyed by session, so a session that replaces another on this cell gets a fresh editor.
    const Editor = () => (
      <Show when={isEditing() ? editing() : null} keyed>
        {(session) => <CellEditor app={props.app} ctl={props.ctl} row={p.row} column={p.info.col} type={t} anchor={el} initialText={session.initial} onDone={(move) => finishEdit(session, move)} />}
      </Show>
    );
    return (
      <div
        ref={el}
        class={`db-td is-${t}`}
        classList={{
          'is-first': p.sticky,
          'is-focused': isFocused(),
          'is-editing': isEditing(),
          'is-in-range': inRange(p.row.path, p.info.index),
          'is-wrap': wrapSet().has(id),
          'is-readonly': !editable() && t !== 'title',
        }}
        role="gridcell"
        data-col={id}
        aria-selected={isFocused()}
        style={{ width: `${widths()[p.info.index]}px` }}
        onMouseDown={(e) => onCellDown(e, pos)}
        onDblClick={() => !isEditing() && startEdit(pos)}
      >
        <Show
          when={!(isEditing() && (t === 'text' || t === 'number' || t === 'url' || t === 'title'))}
          fallback={<Editor />}
        >
          <Show when={t === 'title'} fallback={
            <Show
              when={t === 'checkbox' && editable()}
              fallback={<div class="db-cell-content"><CellValue value={p.row.cells[p.info.index]} app={props.app} sourcePath={props.sourcePath} rowPath={p.row.path} peek={props.peek} type={t} numberFormat={p.info.numberFormat} color={p.info.color} /></div>}
            >
              <button
                type="button"
                class="db-check"
                classList={{ 'is-on': rawValue(p.row, p.info.col.name) === true }}
                role="checkbox"
                aria-checked={rawValue(p.row, p.info.col.name) === true}
                aria-label={p.info.col.label}
                tabIndex={-1}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleCheckbox(p.row, p.info);
                }}
              >
                <Show when={rawValue(p.row, p.info.col.name) === true}><Icon name="check" size={12} strokeWidth={3} /></Show>
              </button>
            </Show>
          }>
            <div class="db-title-cell">
              <Icon name="file-text" size={15} class="db-title-icon" />
              <FileNameCell file={p.row.file} app={props.app} onOpen={(path, e) => openRow(props.app, path, rowOpenTarget(e), props.peek)} />
              <button
                type="button"
                class="db-open-btn"
                aria-label={peekTip}
                onPointerEnter={(e) => showTooltip(e.currentTarget, peekTip, e)}
                onPointerLeave={hideTooltip}
                onClick={(e) => {
                  e.stopPropagation();
                  hideTooltip();
                  openRow(props.app, p.row.path, rowOpenTarget(e), props.peek);
                }}
              >
                <Icon name="panel-right-open" size={14} />
                <span>Peek</span>
              </button>
            </div>
          </Show>
          <Show when={isEditing() && (t === 'date' || t === 'datetime' || t === 'select' || t === 'multiselect' || t === 'tags')}>
            <Editor />
          </Show>
        </Show>
      </div>
    );
  };

  const RowView = (p: { row: ResultRow; group?: ResultGroup; index: number }) => {
    const isSel = () => selected().has(p.row.path);
    return (
      <div
        ref={(el) => createRenderEffect(() => bindGroup(el, p.group))}
        class="db-tr"
        classList={{ 'is-selected': isSel(), 'is-peeked': props.peeked?.() === p.row.path }}
        role="row"
        aria-rowindex={p.index + 2}
        data-path={p.row.path}
        style={{ height: `${rowH()}px`, width: `${totalW()}px` }}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest('input, textarea, .bs-editor')) return;
          e.preventDefault();
          openRowMenu(p.row.path, e);
        }}
      >
        <div class="db-gutter" classList={{ 'is-visible': isSel() || selected().size > 0 }}>
          <Show when={p.group}>{(group) => <Grip row={p.row} group={group()} tabIndex={-1} />}</Show>
          <Show when={!hasTitle()}>
            <button type="button" class="db-icon-btn db-row-peek" aria-label={peekTip} title={peekTip}
              onClick={(e) => openRow(props.app, p.row.path, rowOpenTarget(e), props.peek)}>
              <Icon name="panel-right-open" size={14} />
            </button>
          </Show>
          <button type="button" class="db-check db-row-check" classList={{ 'is-on': isSel() }} role="checkbox" aria-checked={isSel()} aria-label="Select row" tabIndex={-1} onClick={() => toggleRow(p.row.path)}>
            <Show when={isSel()}><Icon name="check" size={12} strokeWidth={3} /></Show>
          </button>
        </div>
        <For each={firstCol()}>{(info) => <Cell row={p.row} info={info.item()} sticky />}</For>
        <div class="db-lead" style={{ width: `${leadSpace()}px` }} />
        <For each={visibleCols()}>{(info) => <Cell row={p.row} info={info.item()} />}</For>
      </div>
    );
  };

  const GroupRow = (p: { item: GroupItem; index: number }) => {
    const g = () => p.item.group;
    const groupInfo = () => {
      const id = view()?.groupBy?.property;
      return infos().find((i) => sameProperty(i.col.id, id));
    };
    const chipLike = () => ['select', 'multiselect', 'tags'].includes(groupInfo()?.type ?? '');
    return (
      <div ref={(el) => createRenderEffect(() => bindGroup(el, g()))} class="db-tr db-group-tr" role="row" aria-rowindex={p.index + 2} style={{ height: `${GROUP_H}px`, width: `${totalW()}px` }}>
        <div class="db-group-head" style={{ width: `${gutter() + firstW()}px` }}>
          <button type="button" class="db-group-toggle" aria-expanded={!p.item.collapsed} onClick={() => toggleGroup(g().label)}>
            <Icon name="chevron-right" size={14} class={`db-group-chevron${!p.item.collapsed ? ' is-open' : ''}`} />
            <Show when={chipLike() && g().key !== null} fallback={<span class="db-group-label"><Show when={g().key instanceof Date} fallback={g().label}><DateText app={props.app} value={g().key} withTime={groupInfo()?.type === 'datetime'} /></Show></span>}>
              <Chip label={g().label} color={groupInfo()?.color(g().label) ?? 'gray'} />
            </Show>
            <span class="db-group-count">{g().rows.length}</span>
          </button>
        </div>
        <div class="db-lead" style={{ width: `${leadSpace()}px` }} />
        <For each={visibleCols()}>
          {(col) => {
            const info = () => col.item();
            return (
              <div class="db-td db-group-calc" style={{ width: `${widths()[info().index]}px` }}>
                {sumCell(g().summaries[info().index], info())}
              </div>
            );
          }}
        </For>
      </div>
    );
  };

  const hasCalcs = () => props.result.summaries.some((s) => s !== undefined) || !props.embed;
  const embedHeight = () => {
    const content = HEAD_H + bodyH() + (props.ctl.writable() ? NEW_ROW_H : 0) + (hasCalcs() ? FOOT_H : 0) + 2;
    return Math.min(content, 460);
  };

  return (
    <div class="db-table-wrap" classList={{ 'is-embed': props.embed }}>
      <Show when={grouped()}><Feedback /></Show>
      <div
        ref={scroller}
        class="db-scroll"
        classList={{ 'is-scrolled-x': scrollLeft() > 0 }}
        role="grid"
        aria-rowcount={items().length + 1 + (hasCalcs() ? 1 : 0)}
        aria-colcount={infos().length}
        aria-label="Database table"
        tabIndex={0}
        style={{ height: props.embed ? `${embedHeight()}px` : undefined, '--db-gutter': `${gutter()}px` }}
        onKeyDown={onKeyDown}
      >
        <div class="db-grid" style={{ width: `${totalW()}px` }}>
          <div class="db-thead" role="row" aria-rowindex={1} style={{ height: `${HEAD_H}px`, width: `${totalW()}px` }}>
            <div class="db-gutter is-head" classList={{ 'is-visible': selected().size > 0 }}>
              <button type="button" class="db-check db-row-check" classList={{ 'is-on': allSelected(), 'is-mixed': selected().size > 0 && !allSelected() }} role="checkbox" aria-checked={allSelected()} aria-label="Select all rows" tabIndex={-1} onClick={toggleAll}>
                <Show when={selected().size > 0}><Icon name={allSelected() ? 'check' : 'minus'} size={12} strokeWidth={3} /></Show>
              </button>
            </div>
            <For each={[...firstCol(), ...visibleCols()]}>
              {(column) => {
                const info = () => column.item();
                const id = info().col.id;
                return (
                  <>
                    <Show when={info().index > 0 && info().index === colRange().start}>
                      <div class="db-lead" style={{ width: `${leadSpace()}px` }} />
                    </Show>
                    <div
                      class="db-th"
                      classList={{
                        'is-first': info().index === 0,
                        'is-drop-before': dropBefore() === id && dragCol() !== id,
                        'is-dragging': dragCol() === id,
                        'is-resizing': dragWidth()?.id === id,
                        'is-number': info().type === 'number',
                      }}
                      role="columnheader"
                      data-col={id}
                      aria-sort={sortOf(id) ? (sortOf(id)!.direction === 'ASC' ? 'ascending' : 'descending') : undefined}
                      style={{ width: `${widths()[info().index]}px` }}
                      draggable={props.ctl.writable() && info().index > 0}
                      onDragStart={(e) => {
                        e.dataTransfer?.setData('text/x-tessera-column', id);
                        if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
                        setDragCol(id);
                      }}
                      onDragEnd={() => {
                        setDragCol(null);
                        setDropBefore(null);
                      }}
                      onDragOver={(e) => {
                        if (!dragCol() || info().index === 0) return;
                        e.preventDefault();
                        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                        const after = e.clientX > r.left + r.width / 2;
                        setDropBefore(after ? (colIds()[info().index + 1] ?? '__end') : id);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const moving = dragCol();
                        const before = dropBefore();
                        setDragCol(null);
                        setDropBefore(null);
                        if (moving && before && before !== moving) moveColumn(moving, before === '__end' ? null : before);
                      }}
                    >
                      <button
                        type="button"
                        class="db-th-btn"
                        aria-haspopup="dialog"
                        onClick={(e) => {
                          const th = e.currentTarget.parentElement as HTMLElement;
                          setHeaderMenu(headerMenu()?.el === th ? null : { info: info(), el: th });
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setHeaderMenu({ info: info(), el: e.currentTarget.parentElement as HTMLElement });
                        }}
                      >
                        <Icon name={TYPE_ICONS[info().type]} size={14} class="db-th-icon" />
                        <span class="db-th-label">{info().col.label}</span>
                        <Show when={sortOf(id)}>
                          <Icon name={sortOf(id)!.direction === 'DESC' ? 'arrow-down' : 'arrow-up'} size={12} class="db-th-sort" />
                        </Show>
                      </button>
                      <Show when={props.ctl.writable()}>
                        <div
                          class="db-resize"
                          role="separator"
                          aria-orientation="vertical"
                          aria-label={`Resize ${info().col.label}`}
                          onPointerDown={(e) => startResize(info(), e)}
                          onDblClick={() => props.ctl.editView((v) => {
                            const s = { ...columnWidths(v) };
                            delete s[id];
                            if (Object.keys(s).length) v.columnSize = s;
                            else delete v.columnSize;
                          })}
                        />
                      </Show>
                    </div>
                  </>
                );
              }}
            </For>
            <Show when={props.ctl.writable()}>
              <button
                type="button"
                class="db-th-add"
                aria-label="Add a property"
                classList={{ 'is-drop-before': dropBefore() === '__end' }}
                onClick={(e) => setHeaderMenu(headerMenu()?.el === e.currentTarget ? null : { info: null, el: e.currentTarget })}
              >
                <Icon name="plus" size={14} />
              </button>
            </Show>
          </div>

          <div ref={bodyFocus.ref} class="db-tbody" role="rowgroup" style={{ height: `${bodyH()}px` }}>
            <For each={visibleItems()}>
              {(entry) => {
                // The window changes on every scroll frame; the row only updates when its item does.
                const item = createMemo(entry.item);
                const index = () => visibleIndex().get(entry.key) ?? 0;
                return (
                  <div class="db-row-pos" style={{ transform: `translateY(${offsets()[index()]}px)` }}>
                    {item().kind === 'group'
                      ? <GroupRow item={item() as GroupItem} index={index()} />
                      : <RowView row={(item() as RowItem).row} group={(item() as RowItem).group} index={index()} />}
                  </div>
                );
              }}
            </For>
          </div>

          <Show when={props.ctl.writable()}>
            <div class="db-new-row" style={{ width: `${totalW()}px` }}>
              <button type="button" class="db-new-row-btn" style={{ width: `${viewW()}px` }} onClick={() => void newRow()}>
                <Icon name="plus" size={14} />
                <span>New page</span>
              </button>
            </div>
          </Show>

          <Show when={hasCalcs()}>
            <div class="db-tfoot" role="row" aria-rowindex={items().length + 2} style={{ height: `${FOOT_H}px`, width: `${totalW()}px` }}>
              <div class="db-gutter is-foot" />
              <For each={[...firstCol(), ...visibleCols()]}>
                {(column) => {
                  const info = () => column.item();
                  return (
                    <>
                      <Show when={info().index > 0 && info().index === colRange().start}>
                        <div class="db-lead" style={{ width: `${leadSpace()}px` }} />
                      </Show>
                      <button
                        type="button"
                        class="db-calc"
                        classList={{ 'is-first': info().index === 0, 'is-set': !!props.result.summaries[info().index], 'is-number': info().type === 'number' }}
                        style={{ width: `${widths()[info().index]}px` }}
                        disabled={!props.ctl.writable()}
                        aria-label={`Calculate ${info().col.label}`}
                        onClick={(e) => calcMenu(info(), e)}
                      >
                        <Show when={props.result.summaries[info().index]} fallback={<span class="db-calc-hint">Calculate <Icon name="chevron-down" size={11} /></span>}>
                          {sumCell(props.result.summaries[info().index], info())}
                        </Show>
                      </button>
                    </>
                  );
                }}
              </For>
            </div>
          </Show>
        </div>
      </div>

      <Show when={selected().size > 0}>
        <div class="db-bulk" role="toolbar" aria-label="Selected pages">
          <span class="db-bulk-count">{selected().size} selected</span>
          <span class="db-bulk-sep" />
          <button type="button" class="db-btn is-ghost" onClick={(e) => setBulkEdit(e.currentTarget)}>
            <Icon name="pencil" size={14} /> Edit property
          </button>
          <button type="button" class="db-btn is-ghost is-danger" onClick={() => void deleteSelected()}>
            <Icon name="trash-2" size={14} /> Delete
          </button>
          <button type="button" class="db-icon-btn" aria-label="Clear selection" onClick={() => setSelected(new Set<string>())}>
            <Icon name="x" size={14} />
          </button>
        </div>
      </Show>

      <Show when={bulkEdit()}>
        {(el) => (
          <BulkEditPopover
            app={props.app}
            ctl={props.ctl}
            anchor={el()}
            paths={[...selected()]}
            infos={infos()}
            onClose={() => setBulkEdit(null)}
          />
        )}
      </Show>

      <Show when={headerMenu()}>
        {(m) => <HeaderMenu app={props.app} ctl={props.ctl} info={m().info} anchor={m().el} infos={infos()} addFilter={props.addFilter} onClose={() => setHeaderMenu(null)} />}
      </Show>
    </div>
  );
}

export type { Column };
