/**
 * Public seam: new TableWidget(tableSource) takes complete source lines, including list/quote prefixes.
 * Replace from the first line's start through the Table node's end. Edits dispatch CodeMirror
 * document changes at view.posAtDOM(widget); no caller-owned state is required.
 */
import { WidgetType, EditorView, keymap } from '@codemirror/view';
import { EditorState, EditorSelection, Prec, Transaction } from '@codemirror/state';
import { defaultKeymap, isolateHistory, undo, redo } from '@codemirror/commands';
import { autocompletion, completionKeymap, completionStatus, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import type { App } from '@/core/app';
import type { MenuItem } from '@/ui/api';
import { openExternalUrl } from '@/core/urls';
import { deleteColumn, deleteRow, insertColumn, insertRow, moveColumn, moveRow, parseTable, serializeTable, setAlign, setCell, sortByColumn, sanitizeCell, type TableModel } from '../logic/tableModel';
import { markdownSupport } from '../cm/language';
import { markdownHighlighting } from '../cm/highlight';
import { editorCompletionSources } from '../complete/sources';
import { footnoteNumbers } from './footnoteNumbers';
import { ctxOf, liveContext } from './context';
import { renderMath } from '../render/math';
import { cellRenderer } from './tableInline';
import { clipboardCells, cellsToMarkdown, cellsToTSV, pasteRange } from './tableClipboard';
import { tableViewState, saveTableView, tableFingerprint, type TableViewState } from './tableViews';
import { setTableRaw } from './tableState';
import { fitTableColumns, tableDisplayText, type ColumnMeasure } from './tableLayout';
import './table.css';
export { renderCellHtml } from './tableInline';

export const tableActions = [
  ['row-before', 'Insert row above'], ['row-after', 'Insert row below'], ['row-duplicate', 'Duplicate row'], ['row-delete', 'Delete row'],
  ['row-up', 'Move row up'], ['row-down', 'Move row down'], ['row-select', 'Select row'],
  ['column-before', 'Insert column left'], ['column-after', 'Insert column right'], ['column-duplicate', 'Duplicate column'], ['column-delete', 'Delete column'],
  ['column-left', 'Move column left'], ['column-right', 'Move column right'], ['column-select', 'Select column'],
  ['sort-asc', 'Sort ascending'], ['sort-desc', 'Sort descending'], ['align-left', 'Align left'], ['align-center', 'Align center'], ['align-right', 'Align right'],
  ['copy-tsv', 'Copy range as tab-separated text'], ['copy-markdown', 'Copy range as Markdown'], ['paste', 'Paste range'],
  ['fit', 'Fit column to content'], ['reset-widths', 'Reset widths'], ['sticky', 'Keep first column visible'], ['raw', 'Edit as Markdown'],
] as const;
export type TableAction = typeof tableActions[number][0];
type Cell = { row: number; col: number };
interface TableElement extends HTMLElement { tableController?: TableController }
const tableMetric = (name: string): number => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(`--table-${name}`)) || 1;

export interface TableHost {
  app: App | null;
  path(): string;
  position(): number;
  write(from: number, to: number, insert: string, action: boolean): void;
  leave(before?: boolean): void;
  raw(): void;
  measure(): void;
  view?: EditorView;
  reading?: boolean;
  footnotes?: ReadonlyMap<string, number>;
  toggleTask?(cell: Cell, offset: number, checked: boolean): void;
}

export function tableControllerFor(view: EditorView): TableController | undefined {
  return (view.dom.querySelector<TableElement>('.lp-table-widget[data-active="true"]') ?? view.dom.querySelector<TableElement>('.lp-table-widget'))?.tableController;
}

export class TableWidget extends WidgetType {
  private model: TableModel | null | undefined;
  constructor(readonly text: string, private parse = () => parseTable(text)) { super(); }
  eq(other: TableWidget): boolean { return other.text === this.text; }
  get estimatedHeight(): number { return -1; }
  updateDOM(dom: TableElement): boolean {
    if (dom.tableController?.text === this.text) return true;
    this.model ??= this.parse();
    return dom.tableController?.update(this.text, this.model) ?? false;
  }
  toDOM(view: EditorView): HTMLElement {
    this.model ??= this.parse();
    if (!this.model) { const source = document.createElement('div'); source.textContent = this.text; return source; }
    let ctl: TableController;
    const host: TableHost = {
      app: ctxOf(view.state).app, path: () => ctxOf(view.state).path(), position: () => view.posAtDOM(ctl.wrap), view,
      write: (from, to, insert, action) => view.dispatch({ changes: { from: host.position() + from, to: host.position() + to, insert }, userEvent: action ? 'input.table.action' : 'input.table', annotations: action ? isolateHistory.of('full') : undefined }),
      measure: () => view.requestMeasure(),
      raw: () => { const pos = host.position(); view.dispatch({ selection: { anchor: pos }, effects: setTableRaw.of(pos) }); view.focus(); },
      leave: before => {
        const end = host.position() + ctl.text.length;
        view.dispatch({ selection: { anchor: before ? Math.max(0, host.position() - 1) : Math.min(end + 1, view.state.doc.length) } }); view.focus();
      },
    };
    ctl = new TableController(this.text, host, this.model);
    return ctl.wrap;
  }
  destroy(dom: TableElement): void { dom.tableController?.destroy(); }
  ignoreEvent(): boolean { return true; }
}

export class TableController {
  readonly wrap: TableElement = document.createElement('div');
  readonly scroller = document.createElement('div');
  readonly table = document.createElement('table');
  private surface = document.createElement('div');
  private edges = document.createElement('div');
  private body = document.createElement('tbody');
  private status = document.createElement('span');
  model: TableModel;
  private renderInline = cellRenderer(label => this.host.view?.state.field(footnoteNumbers, false)?.byLabel.get(label) ?? (this.host.footnotes?.has(label) ? this.host.footnotes.get(label)! + 1 : undefined));
  private active: Cell = { row: -1, col: 0 };
  private anchor: Cell | null = null;
  private editor: EditorView | null = null;
  private editing: Cell | null = null;
  private syncing = false;
  private dead = false;
  private dirty = false;
  private start = 0;
  private rowHeight = tableMetric('cell-height');
  private windowSize = Math.ceil(tableMetric('scroll-height') / this.rowHeight) + 4;
  private defaultWidth = tableMetric('column-width');
  private minWidth = tableMetric('min-column-width');
  private maxWidth = tableMetric('max-column-width');
  private rowHeights = new Map<number, number>();
  private resizeObserver: ResizeObserver | null = null;
  private layoutObserver: ResizeObserver | null = null;
  private available = 0;
  private fitted: number[] = [];
  private measures: ColumnMeasure[] = [];
  private fitFrame = 0;
  private fitTimer: ReturnType<typeof setTimeout> | undefined;
  private fitVersion = 0;
  private resizeFrame = 0;
  private pendingWidth = 0;
  private fontKey = '';
  private textWidths = new Map<string, number>();
  private topSpacer: HTMLElement | null = null;
  private bottomSpacer: HTMLElement | null = null;
  private frame = 0;
  private shiftWheel = false;
  private widths: TableViewState;
  private offSettings: (() => void) | undefined;
  private dragging: { kind: 'row' | 'column'; at: number } | null = null;
  private selecting = false;
  private resizing: { col: number; x: number; width: number; button: HTMLElement } | null = null;
  private imageResources = new Map<string, { stamp: number | undefined; url: Promise<string> }>();

  constructor(public text: string, readonly host: TableHost, model: TableModel) {
    this.model = model;
    this.wrap.className = 'lp-table-widget'; this.wrap.tableController = this;
    this.widths = tableViewState(host.app, host.path(), 0, this.model.header);
    this.scroller.className = 'lp-table-scroll'; this.scroller.tabIndex = -1;
    this.table.className = 'lp-table'; this.table.setAttribute('role', 'grid'); this.table.setAttribute('aria-label', 'Markdown table');
    this.table.setAttribute('aria-multiselectable', 'true');
    this.status.className = 'lp-table-status'; this.status.setAttribute('role', 'status'); this.status.setAttribute('aria-live', 'polite');
    const bar = this.wrap.appendChild(document.createElement('div')); bar.className = 'lp-table-toolbar';
    if (!host.reading) {
      bar.append(this.button('Add row', () => this.act('row-after', { row: this.model.rows.length - 1, col: 0 })), this.button('Add column', () => this.act('column-after', { row: -1, col: this.model.header.length - 1 })), this.button('Edit as Markdown', () => this.act('raw')));
    }
    bar.append(this.button('Table actions', e => this.menu(e)), this.status);
    const viewport = this.wrap.appendChild(document.createElement('div')); viewport.className = 'lp-table-viewport';
    viewport.append(this.scroller); this.scroller.append(this.surface);
    this.surface.className = 'lp-table-surface'; this.edges.className = 'lp-table-edges';
    this.surface.append(this.table, this.edges);
    const fades = this.scroller.appendChild(document.createElement('div')); fades.className = 'lp-table-fades'; fades.setAttribute('aria-hidden', 'true');
    this.scroller.addEventListener('scroll', this.scroll, { passive: true });
    this.scroller.addEventListener('pointerenter', this.enterScroller);
    this.scroller.addEventListener('pointerleave', this.leaveScroller);
    this.wrap.addEventListener('keydown', this.keydown);
    this.wrap.addEventListener('copy', this.copy);
    this.wrap.addEventListener('paste', this.paste);
    this.wrap.addEventListener('focusout', () => queueMicrotask(() => { if (!this.dead && this.editor && !this.editor.hasFocus) this.finish(); }));
    this.wrap.addEventListener('pointerup', this.pointerUp);
    this.wrap.addEventListener('pointercancel', this.pointerUp);
    this.wrap.addEventListener('pointermove', this.pointerMove);
    this.offSettings = host.app?.settings.onChange?.(() => {
      if (!this.wrap.isConnected) return;
      const next = tableViewState(host.app, host.path(), host.position(), this.model.header);
      if (JSON.stringify(next.widths) !== JSON.stringify(this.widths.widths) || next.sticky !== this.widths.sticky) { this.widths = next; this.applyWidths(); }
      this.scheduleFit();
    });
    if (typeof ResizeObserver !== 'undefined') this.resizeObserver = new ResizeObserver(entries => {
      let changed = false;
      for (const entry of entries) {
        const row = Number((entry.target as HTMLElement).dataset.row), height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height;
        if (height > 0 && Math.abs((this.rowHeights.get(row) ?? this.rowHeight) - height) > 0.5) { this.rowHeights.set(row, height); changed = true; }
      }
      if (changed) this.updateSpacers();
    });
    if (typeof ResizeObserver !== 'undefined') {
      this.layoutObserver = new ResizeObserver(entries => {
        for (const entry of entries) if (entry.target === this.scroller && entry.contentRect.width > 0 && entry.contentRect.width !== this.available) {
          this.available = entry.contentRect.width;
          if (!this.editor) {
            if (this.measures.length) this.applyWidths();
            else this.fitNow();
          }
        }
      });
      this.layoutObserver.observe(this.scroller);
    }
    document.fonts?.addEventListener('loadingdone', this.scheduleFit);
    this.render();
    queueMicrotask(() => {
      if (this.dead || !this.wrap.isConnected) return;
      this.widths = tableViewState(host.app, host.path(), host.position(), this.model.header);
      this.available = this.scroller.getBoundingClientRect().width;
      this.fitNow();
    });
  }

  private button(label: string, click: (e: MouseEvent) => void, keepFocus = true): HTMLButtonElement {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.title = label; b.setAttribute('aria-label', label);
    if (keepFocus) b.addEventListener('mousedown', e => e.preventDefault());
    b.addEventListener('click', click); return b;
  }
  get cellEditor(): EditorView | null { return this.editor; }
  private value({ row, col }: Cell): string { return (row < 0 ? this.model.header : this.model.rows[row])?.[col] ?? ''; }
  private cellAt({ row, col }: Cell): HTMLElement | null { return this.table.querySelector(`.lp-cell[data-row="${row}"][data-col="${col}"]`); }
  private clamp(p: Cell): Cell { return { row: Math.max(-1, Math.min(this.model.rows.length - 1, p.row)), col: Math.max(0, Math.min(this.model.header.length - 1, p.col)) }; }

  update(text: string, model = parseTable(text)): boolean {
    if (text === this.text) return true;
    if (!model) return false;
    const previous = this.model;
    const shapeChanged = model.header.length !== this.model.header.length || model.rows.length !== this.model.rows.length;
    const editing = shapeChanged && this.editing && this.editor?.hasFocus ? { ...this.editing, selection: this.editor.state.selection.main, cells: this.editing.row < 0 ? this.model.header : this.model.rows[this.editing.row], header: this.model.header[this.editing.col].trim() } : null;
    this.text = text; this.model = model;
    if (shapeChanged) {
      this.dirty = false; this.finish(); this.active = this.clamp(this.active); this.render();
      this.status.textContent = `${model.rows.length} rows, ${model.header.length} columns`;
      if (editing) queueMicrotask(() => {
        if (this.dead || !this.wrap.isConnected) return;
        const matching = model.rows.map((cells, row) => ({ cells, row })).filter(r => r.cells.length === editing.cells.length && r.cells.every((cell, i) => cell === editing.cells[i].trim()));
        const row = editing.row < 0 ? -1 : matching.sort((a, b) => Math.abs(a.row - editing.row) - Math.abs(b.row - editing.row))[0]?.row ?? editing.row;
        const col = model.header[editing.col] === editing.header ? editing.col : model.header.indexOf(editing.header);
        this.focus(this.clamp({ row, col: col < 0 ? editing.col : col }), true);
        const editor = this.editor;
        if (editor) editor.dispatch({ selection: { anchor: Math.min(editing.selection.anchor, editor.state.doc.length), head: Math.min(editing.selection.head, editor.state.doc.length) } });
      });
      return true;
    }
    if (this.editing && this.editor) {
      const value = this.value(this.editing), old = this.editor.state.doc.toString();
      if (value !== sanitizeCell(old)) {
        let a = 0, b = old.length, c = value.length;
        while (a < b && a < c && old[a] === value[a]) a++;
        while (b > a && c > a && old[b - 1] === value[c - 1]) { b--; c--; }
        this.syncing = true;
        this.editor.dispatch({ changes: { from: a, to: b, insert: value.slice(a, c) }, annotations: Transaction.addToHistory.of(false) });
        this.syncing = false;
      }
    }
    for (const cell of this.table.querySelectorAll<HTMLElement>('.lp-cell')) {
      const p = { row: Number(cell.dataset.row), col: Number(cell.dataset.col) };
      if (previous.aligns[p.col] !== model.aligns[p.col]) cell.parentElement!.style.textAlign = model.aligns[p.col] ?? '';
      if (this.editor && cell.contains(this.editor.dom)) continue;
      const old = (p.row < 0 ? previous.header : previous.rows[p.row])?.[p.col] ?? '';
      if (old !== this.value(p)) this.fill(cell, this.value(p));
    }
    if (!this.editor) this.scheduleFit();
    return true;
  }

  private write(next: string, action: boolean): void {
    if (next === this.text) return;
    const before = this.text; this.text = next;
    let from = 0, to = before.length, end = next.length;
    while (from < to && from < end && before[from] === next[from]) from++;
    while (to > from && end > from && before[to - 1] === next[end - 1]) { to--; end--; }
    this.host.write(from, to, next.slice(from, end), action);
  }
  private commit(model: TableModel, focus?: Cell): void {
    this.finish(); this.model = model;
    this.write(serializeTable(model, { align: this.host.app?.settings.store.editor.alignTableSource !== false, force: true }), true);
    this.dirty = false; if (this.widths.widths.length || this.widths.sticky) this.persist(); this.rowHeights.clear(); this.render(); if (focus) this.focus(this.clamp(focus), true);
    this.status.textContent = `${this.model.rows.length} rows, ${this.model.header.length} columns`;
  }
  private format(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.write(serializeTable(this.model, { align: this.host.app?.settings.store.editor.alignTableSource !== false, force: true }), false);
  }
  private finish(): void {
    if (!this.editor) return;
    const editor = this.editor, cell = this.editing && this.cellAt(this.editing);
    this.editor = null; this.editing = null; editor.destroy();
    if (cell) this.fill(cell, this.value({ row: Number(cell.dataset.row), col: Number(cell.dataset.col) }));
    this.format(); this.scheduleFit();
    if ((this.widths.widths.length || this.widths.sticky) && this.widths.fingerprint !== tableFingerprint(this.model.header)) this.persist();
  }

  private edit(p: Cell, select = false): void {
    if (this.host.reading) return;
    if (this.editing?.row === p.row && this.editing.col === p.col && this.editor) { this.editor.focus(); return; }
    this.finish(); this.active = p; this.anchor = null; this.markSelection();
    for (const el of this.host.view?.dom.querySelectorAll<HTMLElement>('.lp-table-widget') ?? []) delete el.dataset.active;
    this.wrap.dataset.active = 'true';
    const cell = this.cellAt(p); if (!cell) return;
    cell.replaceChildren(); this.editing = p;
    this.host.view?.dispatch({ annotations: isolateHistory.of('before') });
    const ctx = this.host.view ? ctxOf(this.host.view.state) : null;
    const text = this.value(p);
    this.editor = new EditorView({ parent: cell, state: EditorState.create({ doc: text, selection: { anchor: select ? 0 : text.length, head: text.length }, extensions: [
      markdownSupport(), markdownHighlighting(), EditorView.lineWrapping,
      EditorView.inputHandler.of((v, from, to, text) => {
        if (from === to || text.length !== 1 || !'*_~=`$'.includes(text) || this.host.app?.settings.store.editor.autoPairMarkdown === false) return false;
        v.dispatch({ changes: [{ from, insert: text }, { from: to, insert: text }], selection: EditorSelection.range(from + 1, to + 1), userEvent: 'input.type' }); return true;
      }),
      ...(ctx ? [liveContext.of(ctx)] : []),
      ...(this.host.app ? [autocompletion({ override: editorCompletionSources(this.host.app), icons: false, activateOnTypingDelay: 50, interactionDelay: 0 })] : []),
      ...(this.host.app?.settings.store.editor.autoPairBrackets !== false ? [closeBrackets()] : []),
      Prec.highest(EditorView.domEventHandlers({ keydown: e => this.editorKey(e), paste: e => { this.paste(e); return e.defaultPrevented; }, blur: () => { queueMicrotask(() => { if (!this.dead && this.editor && !this.editor.hasFocus && !this.wrap.contains(document.activeElement)) this.finish(); }); return false; } })),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...completionKeymap]),
      EditorView.contentAttributes.of({ 'aria-label': `Row ${p.row + 2}, column ${p.col + 1}`, spellcheck: String(this.host.app?.settings.store.editor.spellcheck ?? true) }),
      EditorView.updateListener.of(u => {
        if (!u.docChanged || this.syncing) return;
        const value = sanitizeCell(u.state.doc.toString());
        // Only the edited line is reconstructed during typing. Padding waits until the cell closes.
        this.model = setCell(this.model, p.row, p.col, value);
        const lines = this.text.split('\n'), line = p.row < 0 ? 0 : p.row + 2;
        const prefix = this.model.format?.prefixes[line] ?? this.model.prefix;
        const cells = p.row < 0 ? this.model.header : this.model.rows[p.row];
        lines[line] = prefix + '| ' + cells.join(' | ') + ' |';
        this.dirty = true; this.write(lines.join('\n'), false);
      }),
    ] }) });
    this.editor.focus();
  }

  private editorKey(e: KeyboardEvent): boolean {
    if (e.isComposing || !this.editor) return false;
    const v = this.editor, sel = v.state.selection.main, p = this.active;
    if (!e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && completionStatus(v.state) === 'active' && ['Enter', 'ArrowUp', 'ArrowDown', 'Escape'].includes(e.key)) return false;
    const insert = (s: string) => v.dispatch(v.state.replaceSelection(s), { userEvent: 'input.type' });
    if ((e.metaKey || e.ctrlKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
      this.finish(); if (this.host.view) { (e.key.toLowerCase() === 'y' || e.shiftKey ? redo : undo)(this.host.view); this.host.view.focus(); }
    } else if (e.key === 'Escape' || e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { this.finish(); this.host.leave(); }
    else if (e.key === 'Enter' && e.shiftKey) insert('<br>');
    else if (e.key === 'Enter') {
      const before = v.state.sliceDoc(0, sel.from).split(/<br\s*\/?>/i).pop() ?? '';
      const item = /^\s*(- |(\d+)\. )/.exec(before);
      if (item && this.host.app?.settings.store.editor.smartLists !== false) insert('<br>' + (item[2] ? `${Number(item[2]) + 1}. ` : '- '));
      else this.navigate({ row: p.row + 1, col: p.col });
    } else if (e.key === 'Tab') {
      const n = p.col + (e.shiftKey ? -1 : 1), cols = this.model.header.length;
      this.navigate(n < 0 ? { row: p.row - 1, col: cols - 1 } : n >= cols ? { row: p.row + 1, col: 0 } : { row: p.row, col: n });
    } else if (e.altKey && e.key.startsWith('Arrow')) this.altMove(e.key);
    else if (e.shiftKey && e.key.startsWith('Arrow')) { this.finish(); this.extend(e.key); }
    else if (sel.empty && e.key === 'ArrowUp' && v.moveToLineBoundary(sel, false, true).head === 0) this.navigate({ row: p.row - 1, col: p.col });
    else if (sel.empty && e.key === 'ArrowDown' && v.moveToLineBoundary(sel, true, true).head === v.state.doc.length) this.navigate({ row: p.row + 1, col: p.col });
    else if (sel.empty && e.key === 'ArrowLeft' && sel.head === 0) this.navigate({ row: p.row, col: p.col - 1 });
    else if (sel.empty && e.key === 'ArrowRight' && sel.head === v.state.doc.length) this.navigate({ row: p.row, col: p.col + 1 });
    else if (e.key === 'F10' && e.shiftKey) this.menu();
    else return false;
    e.preventDefault(); e.stopPropagation(); return true;
  }
  private navigate(p: Cell): void {
    if (p.row < -1) { this.finish(); this.host.leave(true); }
    else if (p.row >= this.model.rows.length) this.commit(insertRow(this.model, this.model.rows.length), p);
    else this.focus(this.clamp(p), true);
  }
  private focus(p: Cell, edit = false): void {
    this.finish(); this.active = p;
    if (this.virtual && p.row >= 0 && (p.row < this.start || p.row >= this.start + this.windowSize)) { this.start = Math.max(0, p.row - 2); this.renderBody(); this.scroller.scrollTop = this.offsetAt(this.start); }
    const cell = this.cellAt(p); if (!cell) return;
    cell.focus({ preventScroll: true }); cell.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    if (edit) this.edit(p, true);
  }
  private delta(key: string): Cell { return { row: this.active.row + (key === 'ArrowUp' ? -1 : key === 'ArrowDown' ? 1 : 0), col: this.active.col + (key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0) }; }
  private extend(key: string): void { this.anchor ??= { ...this.active }; this.focus(this.clamp(this.delta(key))); this.markSelection(); }
  private altMove(key: string): void { this.act(key === 'ArrowUp' ? 'row-up' : key === 'ArrowDown' ? 'row-down' : key === 'ArrowLeft' ? 'column-left' : 'column-right'); }
  private keydown = (e: KeyboardEvent) => {
    if (this.editor || e.isComposing || (e.target as HTMLElement).tagName === 'BUTTON') return;
    if (e.altKey && e.key.startsWith('Arrow')) this.altMove(e.key);
    else if (e.shiftKey && e.key.startsWith('Arrow')) this.extend(e.key);
    else if (e.key.startsWith('Arrow')) { this.anchor = null; this.focus(this.clamp(this.delta(e.key))); this.markSelection(); }
    else if (e.key === 'F10' && e.shiftKey || e.key === 'ContextMenu') this.menu();
    else if (e.key === 'Escape' || e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { this.anchor = null; this.host.leave(); }
    else if (e.key === 'Tab') {
      const col = this.active.col + (e.shiftKey ? -1 : 1), count = this.model.header.length;
      const next = col < 0 ? { row: this.active.row - 1, col: count - 1 } : col >= count ? { row: this.active.row + 1, col: 0 } : { row: this.active.row, col };
      if (this.host.reading) { if (next.row < -1 || next.row >= this.model.rows.length) return; this.focus(next); }
      else this.navigate(next);
    }
    else if (e.key === 'Enter' && !this.host.reading) this.edit(this.active);
    else return;
    e.preventDefault(); e.stopPropagation();
  };

  private range(): { r0: number; r1: number; c0: number; c1: number } {
    const a = this.anchor ?? this.active, b = this.active;
    return { r0: Math.min(a.row, b.row), r1: Math.max(a.row, b.row), c0: Math.min(a.col, b.col), c1: Math.max(a.col, b.col) };
  }
  private selected(): string[][] {
    const { r0, r1, c0, c1 } = this.range();
    return Array.from({ length: r1 - r0 + 1 }, (_, r) => Array.from({ length: c1 - c0 + 1 }, (_, c) => this.value({ row: r + r0, col: c + c0 })));
  }
  private markSelection(): void {
    const { r0, r1, c0, c1 } = this.range();
    for (const el of this.table.querySelectorAll<HTMLElement>('.lp-cell')) {
      const r = Number(el.dataset.row), c = Number(el.dataset.col);
      el.setAttribute('aria-selected', String(!!this.anchor && r >= r0 && r <= r1 && c >= c0 && c <= c1));
      el.tabIndex = r === this.active.row && c === this.active.col ? 0 : -1;
    }
  }
  private copy = (e: ClipboardEvent) => {
    if (!this.anchor) return;
    e.preventDefault(); e.stopPropagation(); e.clipboardData?.setData('text/plain', cellsToTSV(this.selected())); e.clipboardData?.setData('text/markdown', cellsToMarkdown(this.selected()));
  };
  private paste = (e: ClipboardEvent) => {
    if (this.host.reading) return;
    let values = clipboardCells(e.clipboardData?.getData('text/plain') ?? '', e.clipboardData?.getData('text/html') ?? '');
    if (!values && this.anchor) values = [[e.clipboardData?.getData('text/plain') ?? '']];
    if (!values) {
      const plain = e.clipboardData?.getData('text/plain') ?? '';
      if (this.editor && /[\r\n]/.test(plain)) { e.preventDefault(); e.stopPropagation(); this.editor.dispatch(this.editor.state.replaceSelection(plain.replace(/\r\n?|\n/g, '<br>')), { userEvent: 'input.paste' }); }
      return;
    }
    e.preventDefault(); e.stopPropagation(); const { r0, r1, c0, c1 } = this.range();
    if (this.anchor) {
      const source = values;
      values = Array.from({ length: Math.max(r1 - r0 + 1, source.length) }, (_, r) => Array.from({ length: Math.max(c1 - c0 + 1, source[0].length) }, (_, c) => source[r % source.length][c % source[0].length] ?? ''));
    }
    this.commit(pasteRange(this.model, r0, c0, values), { row: r0, col: c0 });
  };

  private fill(cell: HTMLElement, text: string): void {
    cell.innerHTML = this.renderInline(text);
    for (const el of cell.querySelectorAll<HTMLElement>('.md-math[data-tex]')) void renderMath(el.dataset.tex ?? '', el, false).then(() => { if (!this.dead) this.host.measure(); });
    for (const img of cell.querySelectorAll<HTMLImageElement>('img, .internal-embed')) {
      const source = img.dataset.src ?? img.getAttribute('src') ?? '';
      const path = this.host.app?.metadata.resolve(source, this.host.path());
      if (!path) continue;
      const app = this.host.app!, stamp = app.vault.get(path)?.stat.mtime;
      let resource = this.imageResources.get(path);
      if (!resource || resource.stamp !== stamp) {
        resource = { stamp, url: app.vault.resourceUrl(path) }; this.imageResources.set(path, resource);
        const pending = resource;
        void resource.url.catch(() => { if (this.imageResources.get(path) === pending) this.imageResources.delete(path); });
        if (this.imageResources.size > 256) this.imageResources.delete(this.imageResources.keys().next().value!);
      }
      void resource.url.then(url => {
        if (this.dead || !cell.contains(img)) return;
        const image = document.createElement('img'); image.src = url; image.alt = img.dataset.alias ?? img.getAttribute('alt') ?? source; img.replaceWith(image);
      }).catch(() => { if (!this.dead && cell.contains(img)) img.setAttribute('title', 'Image unavailable'); });
    }
  }
  private buildCell(row: number, col: number): HTMLTableCellElement {
    const td = document.createElement(row < 0 ? 'th' : 'td'); td.setAttribute('role', 'presentation'); td.style.textAlign = this.model.aligns[col] ?? '';
    const cell = td.appendChild(document.createElement('div')); cell.className = 'lp-cell'; cell.dataset.row = String(row); cell.dataset.col = String(col);
    cell.setAttribute('role', row < 0 ? 'columnheader' : 'gridcell'); cell.setAttribute('aria-colindex', String(col + 1)); cell.setAttribute('aria-label', `Row ${row + 2}, column ${col + 1}`);
    this.fill(cell, this.value({ row, col }));
    cell.addEventListener('focus', () => {
      if (!this.anchor) this.active = { row, col };
      for (const el of this.host.view?.dom.querySelectorAll<HTMLElement>('.lp-table-widget') ?? []) delete el.dataset.active;
      this.wrap.dataset.active = 'true';
    });
    cell.addEventListener('pointerdown', e => {
      if ((e.target as Element).closest('a,input') || this.editor?.dom.contains(e.target as Node)) return;
      if (e.shiftKey) { this.finish(); this.anchor ??= { ...this.active }; this.active = { row, col }; this.markSelection(); e.preventDefault(); return; }
      e.preventDefault(); if (!this.editor) cell.focus(); this.active = { row, col }; this.anchor = null; this.selecting = true;
    });
    cell.addEventListener('pointerenter', e => {
      if (!e.buttons || !this.selecting) return;
      this.finish();
      this.anchor ??= { ...this.active }; this.active = { row, col }; this.markSelection();
    });
    cell.addEventListener('click', e => {
      const target = e.target as HTMLElement;
      const cb = target.closest<HTMLInputElement>('.lp-cell-task');
      if (cb) {
        e.stopPropagation(); const p = { row, col }, text = this.value(p), at = Number(cb.dataset.taskOffset) + 1;
        if (this.host.toggleTask) { cb.checked = text[at] !== ' '; this.host.toggleTask(p, at, !cb.checked); return; }
        this.commit(setCell(this.model, row, col, text.slice(0, at) + (cb.checked ? 'x' : ' ') + text.slice(at + 1))); return;
      }
      const link = target.closest<HTMLAnchorElement>('a');
      if (link) {
        e.preventDefault(); e.stopPropagation(); const app = this.host.app;
        if (link.dataset.tag) { app?.commands.execute('search:open'); window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: `tag:${link.dataset.tag}` } })); }
        else if (link.dataset.footnoteLabel) {
          const view = this.host.view;
          const item = view?.state.field(footnoteNumbers, false)?.items.find(item => item.kind === 'def' && item.label === link.dataset.footnoteLabel);
          if (view && item) { this.finish(); view.dispatch({ selection: { anchor: item.pos }, scrollIntoView: true }); view.focus(); }
          else [...(this.wrap.closest('.md-rendered')?.querySelectorAll<HTMLElement>('[id]') ?? [])].find(el => el.id === link.getAttribute('href')?.slice(1))?.scrollIntoView({ block: 'nearest' });
        }
        else if (link.dataset.href) void app?.workspace.openLink(link.dataset.href, this.host.path());
        else openExternalUrl(link.href);
        return;
      }
      if (!this.anchor) this.edit({ row, col });
    });
    cell.addEventListener('contextmenu', e => { this.active = { row, col }; this.menu(e); });
    if (!this.host.reading && (row < 0 || col === 0)) {
      const kind = row < 0 ? 'column' : 'row';
      const handle = this.button(`${kind === 'row' ? 'Row' : 'Column'} ${row < 0 ? col + 1 : row + 1} actions`, e => { this.active = { row, col }; this.menu(e, kind); }, false);
      handle.className = 'lp-table-handle'; handle.textContent = '⋮'; handle.draggable = true;
      handle.addEventListener('keydown', e => { if (e.altKey && e.key.startsWith('Arrow')) { this.active = { row, col }; this.altMove(e.key); e.preventDefault(); e.stopPropagation(); } });
      handle.addEventListener('dragstart', e => { this.finish(); this.dragging = { kind, at: row < 0 ? col : row }; e.dataTransfer?.setData('text/plain', kind); });
      handle.addEventListener('dragend', () => this.dragging = null);
      td.append(handle);
    }
    td.addEventListener('dragover', e => { if (this.dragging) e.preventDefault(); });
    td.addEventListener('drop', e => {
      if (!this.dragging) return;
      e.preventDefault(); const { kind, at } = this.dragging; this.dragging = null;
      if (kind === 'column') {
        const widths = this.model.header.map((_, i) => this.widths.widths[i] ?? this.defaultWidth);
        widths.splice(col, 0, widths.splice(at, 1)[0]); this.widths.widths = widths;
      }
      this.commit(kind === 'row' ? moveRow(this.model, at, Math.max(0, row)) : moveColumn(this.model, at, col));
    });
    return td;
  }

  private get virtual(): boolean { return this.model.rows.length > 60; }

  private renderEdges(): void {
    this.edges.replaceChildren();
    this.model.header.forEach((_, col) => {
      const edge = this.button(`Resize column ${col + 1}`, () => {});
      edge.className = 'lp-table-resize'; edge.textContent = '';
      edge.title = 'Drag to resize. Double-click to fit. Arrow keys resize; Home fits.';
      edge.setAttribute('role', 'separator'); edge.setAttribute('aria-orientation', 'vertical');
      edge.setAttribute('aria-valuemin', String(this.minWidth)); edge.setAttribute('aria-valuemax', String(this.maxWidth));
      edge.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault(); this.finish();
        this.resizing = { col, x: e.clientX, width: this.fitted[col] ?? this.defaultWidth, button: edge };
        edge.classList.add('is-resizing'); edge.setPointerCapture(e.pointerId);
      });
      edge.addEventListener('lostpointercapture', this.pointerUp);
      edge.addEventListener('dblclick', () => this.act('fit', { row: -1, col }));
      edge.addEventListener('keydown', e => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          this.resize(col, (this.fitted[col] ?? this.defaultWidth) + (e.key === 'ArrowRight' ? 1 : -1) * tableMetric('resize-step'));
          this.persist(); e.preventDefault(); e.stopPropagation();
        }
        if (e.key === 'Home') { this.act('fit', { row: -1, col }); e.preventDefault(); }
      });
      this.edges.append(edge);
    });
  }

  private render(): void {
    this.table.replaceChildren(); this.table.setAttribute('aria-rowcount', String(this.model.rows.length + 1)); this.table.setAttribute('aria-colcount', String(this.model.header.length));
    const group = this.table.appendChild(document.createElement('colgroup'));
    for (const _ of this.model.header) group.appendChild(document.createElement('col'));
    const head = this.table.appendChild(document.createElement('thead')).appendChild(document.createElement('tr')); head.setAttribute('role', 'row'); head.setAttribute('aria-rowindex', '1');
    this.model.header.forEach((_, c) => head.append(this.buildCell(-1, c)));
    this.wrap.classList.toggle('lp-table-virtual', this.virtual);
    this.body = this.table.appendChild(document.createElement('tbody')); this.renderBody(); this.renderEdges(); this.applyWidths(); this.scheduleFit();
  }
  private renderBody(): void {
    this.resizeObserver?.disconnect(); this.body.replaceChildren(); this.topSpacer = null; this.bottomSpacer = null;
    const virtual = this.virtual;
    this.start = virtual ? Math.min(this.start, Math.max(0, this.model.rows.length - this.windowSize)) : 0;
    const end = virtual ? Math.min(this.model.rows.length, this.start + this.windowSize) : this.model.rows.length;
    const spacer = (count: number) => { if (!count) return; const tr = this.body.appendChild(document.createElement('tr')); tr.className = 'lp-table-spacer'; tr.setAttribute('aria-hidden', 'true'); const td = tr.appendChild(document.createElement('td')); td.colSpan = this.model.header.length; td.style.height = `${count * this.rowHeight}px`; return td; };
    this.topSpacer = spacer(this.start) ?? null;
    for (let r = this.start; r < end; r++) {
      const tr = this.body.appendChild(document.createElement('tr')); tr.dataset.row = String(r); tr.setAttribute('role', 'row'); tr.setAttribute('aria-rowindex', String(r + 2));
      this.model.header.forEach((_, c) => tr.append(this.buildCell(r, c))); if (virtual) this.resizeObserver?.observe(tr);
    }
    this.bottomSpacer = spacer(this.model.rows.length - end) ?? null; this.updateSpacers(); this.markSelection();
  }
  private offsetAt(row: number): number {
    let offset = 0; for (let r = 0; r < row; r++) offset += this.rowHeights.get(r) ?? this.rowHeight; return offset;
  }
  private updateSpacers(): void {
    if (this.topSpacer) this.topSpacer.style.height = this.offsetAt(this.start) + 'px';
    if (this.bottomSpacer) this.bottomSpacer.style.height = (this.offsetAt(this.model.rows.length) - this.offsetAt(Math.min(this.start + this.windowSize, this.model.rows.length))) + 'px';
  }
  private scroll = () => {
    if ((!this.virtual && !this.widths.sticky) || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0; this.syncPinnedEdges();
      if (!this.virtual) return;
      let row = 0, offset = 0; while (row < this.model.rows.length && offset < this.scroller.scrollTop) offset += this.rowHeights.get(row++) ?? this.rowHeight; const start = Math.max(0, Math.min(row - 2, this.model.rows.length - this.windowSize));
      if (Math.abs(start - this.start) < 2) return;
      this.finish(); this.start = start; this.renderBody();
    });
  };
  private setShiftWheel(enabled: boolean): void {
    if (enabled === this.shiftWheel) return;
    this.shiftWheel = enabled;
    // Ordinary wheel events stay on the compositor; only Shift+wheel needs cancellation.
    if (enabled) this.scroller.addEventListener('wheel', this.wheel, { passive: false });
    else this.scroller.removeEventListener('wheel', this.wheel);
  }
  private enterScroller = (e: PointerEvent) => {
    this.setShiftWheel(e.shiftKey && !e.ctrlKey && !e.metaKey);
    window.addEventListener('keydown', this.wheelModifier, true);
    window.addEventListener('keyup', this.wheelModifier, true);
    window.addEventListener('blur', this.resetWheel);
  };
  private leaveScroller = () => {
    this.resetWheel();
    window.removeEventListener('keydown', this.wheelModifier, true);
    window.removeEventListener('keyup', this.wheelModifier, true);
    window.removeEventListener('blur', this.resetWheel);
  };
  private resetWheel = () => this.setShiftWheel(false);
  private wheelModifier = (e: KeyboardEvent) => {
    if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Meta') this.setShiftWheel(e.shiftKey && !e.ctrlKey && !e.metaKey);
  };
  private wheel = (e: WheelEvent) => {
    if (!e.shiftKey || e.deltaX || !e.deltaY || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    this.scroller.scrollBy({ left: e.deltaY * (e.deltaMode === 1 ? this.rowHeight : e.deltaMode === 2 ? this.defaultWidth : 1) });
  };
  private pointerMove = (e: PointerEvent) => {
    if (!this.resizing) return;
    this.pendingWidth = this.resizing.width + e.clientX - this.resizing.x;
    if (!this.resizeFrame) this.resizeFrame = requestAnimationFrame(() => {
      this.resizeFrame = 0;
      if (this.resizing) this.resize(this.resizing.col, this.pendingWidth);
    });
  };
  private pointerUp = () => {
    if (this.dead) return;
    this.selecting = false;
    if (this.resizing) {
      if (this.resizeFrame) { cancelAnimationFrame(this.resizeFrame); this.resizeFrame = 0; this.resize(this.resizing.col, this.pendingWidth); }
      this.resizing.button.classList.remove('is-resizing'); this.resizing = null; this.persist();
    } else if (this.anchor) this.cellAt(this.active)?.focus({ preventScroll: true });
  };
  private columnMinimum(col: number): number { return Math.min(this.minWidth, this.measures[col]?.minimum ?? this.minWidth); }
  private resize(col: number, width: number): void { this.widths.widths[col] = Math.max(this.columnMinimum(col), Math.min(this.maxWidth, width)); this.applyWidths(); }
  private syncPinnedEdges(): void { if (this.widths.sticky) this.wrap.style.setProperty('--table-scroll-offset', `${this.scroller.scrollLeft}px`); }

  private fitNow(): void {
    if (this.dead || this.editor || this.resizing || !this.wrap.isConnected) return;
    cancelAnimationFrame(this.fitFrame); this.fitFrame = 0;
    clearTimeout(this.fitTimer); this.fitVersion++;
    const cell = this.cellAt({ row: -1, col: 0 });
    if (!cell) return;
    const style = getComputedStyle(cell);
    this.measureColumns({ font: style.font, padding: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 2 * tableMetric('border-width'), size: parseFloat(style.fontSize) });
  }

  private scheduleFit = (): void => {
    if (this.dead) return;
    clearTimeout(this.fitTimer);
    this.fitVersion++;
    if (this.fitFrame) return;
    this.fitFrame = requestAnimationFrame(() => {
      this.fitFrame = 0;
      if (this.dead || this.editor || this.resizing || !this.wrap.isConnected) return;
      const read = () => {
        const cell = this.cellAt({ row: -1, col: 0 });
        if (!cell) return null;
        const style = getComputedStyle(cell);
        return { font: style.font, padding: parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 2 * tableMetric('border-width'), size: parseFloat(style.fontSize) };
      };
      const write = (metrics: ReturnType<typeof read>) => { if (metrics) this.measureColumns(metrics); };
      if (this.host.view) this.host.view.requestMeasure({ key: this, read, write });
      else write(read());
    });
  };

  private measureColumns(metrics: { font: string; padding: number; size: number }): void {
    if (this.dead || this.editor || this.resizing) return;
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.font = metrics.font;
    if (metrics.font !== this.fontKey) { this.textWidths.clear(); this.fontKey = metrics.font; }
    const ch = ctx.measureText('0').width || metrics.size / 2;
    const measures = this.model.header.map(() => ({ natural: ch + metrics.padding, minimum: ch + metrics.padding }));
    const model = this.model, version = this.fitVersion;
    let row = -1, col = 0;
    const step = () => {
      if (this.dead || this.editor || this.resizing || version !== this.fitVersion) return;
      const start = performance.now();
      // A variable-height table must finish fitting before paint. Virtual tables keep a fixed viewport.
      do {
        const source = (row < 0 ? model.header : model.rows[row])[col] ?? '';
        let width = this.textWidths.get(source);
        if (width === undefined) {
          width = 0;
          for (const line of tableDisplayText(source).split('\n')) width = Math.max(width, ctx.measureText(line).width);
          // Code and emphasis can be wider than plain text in the body font.
          if (/[`*_]/.test(source)) width *= 1.08;
          if (this.textWidths.size >= 2048) this.textWidths.delete(this.textWidths.keys().next().value!);
          this.textWidths.set(source, width);
        }
        measures[col].natural = Math.max(measures[col].natural, Math.ceil(width + metrics.padding));
        if (++col === model.header.length) { col = 0; row++; }
      } while (row < model.rows.length && (!this.virtual || performance.now() - start < 4));
      if (row < model.rows.length) { this.fitTimer = setTimeout(step, 0); return; }
      for (const measure of measures) measure.minimum = measure.natural <= 24 * ch + metrics.padding ? measure.natural : Math.max(this.minWidth, 13 * ch + metrics.padding);
      this.measures = measures; this.applyWidths(); this.host.measure();
    };
    step();
  }

  private applyWidths(): void {
    const columns = this.model.header.map((_, i) => this.measures[i] ?? { natural: this.defaultWidth, minimum: this.minWidth });
    this.fitted = fitTableColumns(columns, this.widths.widths, this.available || this.model.header.length * this.defaultWidth, this.minWidth, this.maxWidth);
    let total = 0;
    const cols = this.table.querySelectorAll('col');
    this.fitted.forEach((width, i) => {
      if (cols[i]) cols[i].style.width = `${width}px`;
      total += width;
      const edge = this.edges.children[i] as HTMLElement | undefined;
      if (edge) { edge.style.left = `${total}px`; edge.style.setProperty('--table-edge', `${total}px`); edge.setAttribute('aria-valuemin', String(Math.floor(this.columnMinimum(i)))); edge.setAttribute('aria-valuenow', String(Math.round(width))); edge.setAttribute('aria-valuetext', `${Math.round(width)} pixels`); }
    });
    this.table.style.width = `${total}px`; this.surface.style.width = `${total}px`;
    this.wrap.classList.toggle('lp-table-sticky', this.widths.sticky);
    this.wrap.style.setProperty('--table-first-width', `${this.fitted[0]}px`); this.syncPinnedEdges();
  }
  private persist(): void {
    const next = { ...this.widths, position: this.host.position(), fingerprint: tableFingerprint(this.model.header) };
    saveTableView(this.host.app, this.host.path(), this.widths, next); this.widths = next;
  }
  private menu(e?: MouseEvent, axis?: 'row' | 'column'): void {
    e?.preventDefault(); e?.stopPropagation();
    const box = this.cellAt(this.active)?.getBoundingClientRect() ?? this.wrap.getBoundingClientRect();
    const items: MenuItem[] = [], { row, col } = this.active;
    const group = (ids: TableAction[], label?: string) => {
      const entries: MenuItem[] = ids.filter(id => {
        if (this.host.reading) return ['fit', 'reset-widths', 'sticky', 'copy-tsv', 'copy-markdown'].includes(id);
        if (axis === 'column' && id.startsWith('row-')) return false;
        if (axis === 'row' && (id.startsWith('column-') || id.startsWith('align-') || id.startsWith('sort-') || id === 'fit' || id === 'reset-widths')) return false;
        return row >= 0 || !id.startsWith('row-') || ['row-after', 'row-select'].includes(id);
      }).map(id => ({
        label: tableActions.find(([action]) => action === id)![1],
        checked: id === 'sticky' ? this.widths.sticky : undefined,
        disabled: id === 'row-up' && row === 0 || id === 'row-down' && row === this.model.rows.length - 1
          || id === 'column-left' && col === 0 || id === 'column-right' && col === this.model.header.length - 1
          || id === 'column-delete' && this.model.header.length === 1,
        onClick: () => this.act(id),
      }));
      if (!entries.length) return;
      if (items.length) items.push({ type: 'separator' });
      items.push(...(label ? [{ label, submenu: entries }] : entries));
    };
    group(['row-before', 'row-after', 'column-before', 'column-after']);
    group(['row-up', 'row-down', 'row-duplicate', 'column-left', 'column-right', 'column-duplicate']);
    group(['row-delete', 'column-delete']);
    group(['row-select', 'column-select']);
    group(['sort-asc', 'sort-desc'], 'Sort');
    group(['align-left', 'align-center', 'align-right'], 'Alignment');
    group(['copy-tsv', 'copy-markdown', 'paste']);
    group(['fit', 'reset-widths'], 'Widths');
    group(['sticky']);
    group(['raw']);
    this.host.app?.ui.menu(items, e ?? { x: box.left, y: box.bottom });
  }
  act(action: TableAction, at = this.active): void {
    this.finish(); this.active = at; const m = this.model, { row, col } = at;
    const apply = (next: TableModel, p = at) => { this.anchor = null; this.commit(next, p); };
    switch (action) {
      case 'row-before': if (row >= 0) apply(insertRow(m, row)); break;
      case 'row-after': apply(insertRow(m, row + 1), { row: row + 1, col }); break;
      case 'row-duplicate': if (row >= 0) { const n = insertRow(m, row + 1); n.rows[row + 1] = [...m.rows[row]]; apply(n, { row: row + 1, col }); } break;
      case 'row-delete': if (row >= 0) apply(deleteRow(m, row)); break;
      case 'row-up': if (row > 0) apply(moveRow(m, row, row - 1), { row: row - 1, col }); break;
      case 'row-down': if (row >= 0 && row < m.rows.length - 1) apply(moveRow(m, row, row + 1), { row: row + 1, col }); break;
      case 'column-before': this.widths.widths.splice(col, 0, 0); apply(insertColumn(m, col)); break;
      case 'column-after': this.widths.widths.splice(col + 1, 0, 0); apply(insertColumn(m, col + 1), { row, col: col + 1 }); break;
      case 'column-duplicate': { this.widths.widths.splice(col + 1, 0, this.widths.widths[col] ?? 0); let n = insertColumn(m, col + 1); n = setCell(n, -1, col + 1, m.header[col]); m.rows.forEach((r, i) => n = setCell(n, i, col + 1, r[col])); apply(n, { row, col: col + 1 }); break; }
      case 'column-delete': if (m.header.length > 1) this.widths.widths.splice(col, 1); apply(deleteColumn(m, col)); break;
      case 'column-left': if (col > 0) { [this.widths.widths[col - 1], this.widths.widths[col]] = [this.widths.widths[col] ?? 0, this.widths.widths[col - 1] ?? 0]; apply(moveColumn(m, col, col - 1), { row, col: col - 1 }); } break;
      case 'column-right': if (col < m.header.length - 1) { [this.widths.widths[col + 1], this.widths.widths[col]] = [this.widths.widths[col] ?? 0, this.widths.widths[col + 1] ?? 0]; apply(moveColumn(m, col, col + 1), { row, col: col + 1 }); } break;
      case 'sort-asc': case 'sort-desc': apply(sortByColumn(m, col, action === 'sort-asc' ? 'asc' : 'desc')); break;
      case 'align-left': case 'align-center': case 'align-right': apply(setAlign(m, col, action.slice(6) as 'left' | 'center' | 'right')); break;
      case 'row-select': this.anchor = { row, col: 0 }; this.active = { row, col: m.header.length - 1 }; this.markSelection(); this.cellAt(this.active)?.focus(); break;
      case 'column-select': this.anchor = { row: -1, col }; this.active = { row: m.rows.length - 1, col }; this.markSelection(); this.cellAt({ row: -1, col })?.focus(); break;
      case 'copy-tsv': case 'copy-markdown': void navigator.clipboard.writeText(action === 'copy-tsv' ? cellsToTSV(this.selected()) : cellsToMarkdown(this.selected())).catch(() => this.host.app?.ui.notice('Copy failed. Use the copy shortcut.')); break;
      case 'paste': void navigator.clipboard.readText().then(text => { const values = clipboardCells(text); if (values && !this.dead) apply(pasteRange(this.model, row, col, values)); }).catch(() => this.host.app?.ui.notice('Paste failed. Use the paste shortcut.')); break;
      case 'fit': this.resize(col, this.measures[col]?.natural ?? this.defaultWidth); this.persist(); break;
      case 'reset-widths': this.widths.widths = []; this.applyWidths(); this.scheduleFit(); this.persist(); break;
      case 'sticky': this.widths.sticky = !this.widths.sticky; this.applyWidths(); this.persist(); break;
      case 'raw': this.host.raw(); break;
    }
    if (!this.dead) this.status.textContent = `${tableActions.find(([id]) => id === action)?.[1]}. ${this.model.rows.length} rows, ${this.model.header.length} columns`;
  }
  destroy(): void {
    this.dead = true; this.layoutObserver?.disconnect(); cancelAnimationFrame(this.fitFrame); cancelAnimationFrame(this.resizeFrame); clearTimeout(this.fitTimer);
    document.fonts?.removeEventListener('loadingdone', this.scheduleFit);
    this.resizeObserver?.disconnect(); cancelAnimationFrame(this.frame); this.offSettings?.(); this.editor?.destroy(); this.editor = null;
    this.scroller.removeEventListener('scroll', this.scroll); this.wrap.tableController = undefined;
    this.leaveScroller();
    this.scroller.removeEventListener('pointerenter', this.enterScroller); this.scroller.removeEventListener('pointerleave', this.leaveScroller);
    this.imageResources.clear();
  }
}
