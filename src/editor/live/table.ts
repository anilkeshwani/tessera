import { openExternalUrl } from '@/core/urls';
import { WidgetType, type EditorView } from '@codemirror/view';
import MarkdownIt from 'markdown-it';
import DOMPurify from 'dompurify';
import {
  deleteColumn, deleteRow, insertColumn, insertRow, moveColumn, moveRow, parseTable, serializeTable, setAlign, setCell, sortByColumn,
  type Align, type TableModel,
} from '../logic/tableModel';
import { parseWikilinkInner, wikilinkDisplay } from '../syntax/patterns';
import { lucideIcon } from '../render/icons';
import { renderMath } from '../render/math';
import { mathPlugin } from '../render/plugins/math';
import { ctxOf } from './context';
import type { MenuItem } from '@/ui/api';

let inlineMd: MarkdownIt | null = null;

/** Inline Markdown of a cell as sanitized HTML, with wikilinks shown as link text. */
export function renderCellHtml(text: string): string {
  inlineMd ??= new MarkdownIt({ html: false, linkify: true }).use(mathPlugin);
  const withLinks = text.replace(/(!?)\[\[([^\]]+)\]\]/g, (_m, bang: string, inner: string) => {
    const p = parseWikilinkInner(inner.replace(/\\\|/g, '|'));
    const shown = bang ? `🖼 ${p.alias ?? p.path}` : wikilinkDisplay(p);
    return `<a class="internal-link" data-href="${p.linktext.replace(/"/g, '&quot;')}">${shown.replace(/</g, '&lt;')}</a>`;
  });
  const html = inlineMd.renderInline(withLinks.replace(/==([^=]+)==/g, '<mark>$1</mark>'));
  // markdown-it escaped the anchors and marks we produced; restore those two constructs only.
  const restored = html
    .replace(/&lt;a class=&quot;internal-link&quot; data-href=&quot;(.*?)&quot;&gt;(.*?)&lt;\/a&gt;/g, '<a class="internal-link" data-href="$1">$2</a>')
    .replace(/&lt;mark&gt;(.*?)&lt;\/mark&gt;/g, '<mark>$1</mark>');
  return DOMPurify.sanitize(restored, { ALLOWED_ATTR: ['class', 'data-href', 'data-tex', 'href', 'title'] });
}

/** Typesets the `$tex$` spans of a cell and tells CodeMirror the widget height changed. */
function typesetCell(cell: HTMLElement, view: EditorView): void {
  for (const m of cell.querySelectorAll<HTMLElement>('.md-math[data-tex]')) void renderMath(m.dataset.tex ?? '', m, false).then(() => view.requestMeasure());
}

interface TableController {
  text: string;
  model: TableModel;
  render(): void;
}

const CTL = new WeakMap<HTMLElement, TableController>();

/** Editable table shown in place of GFM table source in live preview. */
export class TableWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  eq(other: TableWidget): boolean {
    return other.text === this.text;
  }

  get estimatedHeight(): number {
    return (this.text.split('\n').length - 1) * 36 + 8;
  }

  updateDOM(dom: HTMLElement): boolean {
    const ctl = CTL.get(dom);
    if (!ctl) return false;
    const model = parseTable(this.text);
    if (!model) return false;
    const before = ctl.model;
    ctl.text = this.text;
    ctl.model = model;
    const editing = dom.contains(document.activeElement);
    const sameShape = before.rows.length === model.rows.length && before.header.length === model.header.length && before.aligns.join() === model.aligns.join();
    // Our own cell edits already show in the DOM; re-rendering would kill the caret.
    if (!(editing && sameShape)) ctl.render();
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'lp-table-widget';
    const scroller = wrap.appendChild(document.createElement('div'));
    scroller.className = 'lp-table-scroll';
    const table = scroller.appendChild(document.createElement('table'));
    table.className = 'lp-table';
    const ctl: TableController = { text: this.text, model: parseTable(this.text) ?? { header: [''], aligns: [null], rows: [], prefix: '' }, render: () => {} };
    CTL.set(wrap, ctl);

    const commit = (model: TableModel, focus?: { row: number; col: number; atEnd?: boolean | 'all' }) => {
      const from = view.posAtDOM(wrap);
      const to = from + ctl.text.length;
      const next = serializeTable(model);
      ctl.model = model;
      if (next !== ctl.text) {
        ctl.text = next;
        view.dispatch({ changes: { from, to, insert: next }, userEvent: 'input.table' });
      }
      if (focus) {
        ctl.render();
        focusCell(focus.row, focus.col, focus.atEnd);
      }
    };

    const cellAt = (row: number, col: number): HTMLElement | null =>
      table.querySelector<HTMLElement>(`.lp-cell[data-row="${row}"][data-col="${col}"]`);

    /** Focuses a cell; Tab navigation selects its whole text, like a spreadsheet. */
    const focusCell = (row: number, col: number, atEnd: boolean | 'all' = true) => {
      const cell = cellAt(row, col);
      if (!cell) return;
      cell.focus();
      const sel = window.getSelection();
      if (!sel) return;
      const range = document.createRange();
      range.selectNodeContents(cell);
      if (atEnd !== 'all') range.collapse(!atEnd);
      sel.removeAllRanges();
      sel.addRange(range);
    };

    const leave = (after: boolean) => {
      const from = view.posAtDOM(wrap);
      const to = from + ctl.text.length;
      const doc = view.state.doc;
      let pos: number;
      if (after) pos = to < doc.length ? doc.lineAt(Math.min(doc.length, to + 1)).from : to;
      else pos = from > 0 ? doc.lineAt(from - 1).to : 0;
      if (after && to >= doc.length) {
        view.dispatch({ changes: { from: to, insert: '\n' }, selection: { anchor: to + 1 } });
      } else view.dispatch({ selection: { anchor: pos } });
      view.focus();
    };

    const menu = (e: MouseEvent, row: number, col: number) => {
      const app = ctxOf(view.state).app;
      if (!app) return;
      e.preventDefault();
      const m = ctl.model;
      const bodyRow = row;
      const items: MenuItem[] = [
        { label: 'Insert row above', icon: 'arrow-up', disabled: row < 0, onClick: () => commit(insertRow(m, Math.max(0, bodyRow)), { row: Math.max(0, bodyRow), col }) },
        { label: 'Insert row below', icon: 'arrow-down', onClick: () => commit(insertRow(m, bodyRow + 1), { row: bodyRow + 1, col }) },
        { label: 'Move row up', icon: 'chevron-up', disabled: row <= 0, onClick: () => commit(moveRow(m, row, row - 1), { row: row - 1, col }) },
        { label: 'Move row down', icon: 'chevron-down', disabled: row < 0 || row >= m.rows.length - 1, onClick: () => commit(moveRow(m, row, row + 1), { row: row + 1, col }) },
        { label: 'Delete row', icon: 'trash-2', danger: true, disabled: row < 0, onClick: () => commit(deleteRow(m, row), { row: Math.min(row, m.rows.length - 2), col }) },
        { type: 'separator' },
        { label: 'Insert column left', icon: 'arrow-left', onClick: () => commit(insertColumn(m, col), { row, col }) },
        { label: 'Insert column right', icon: 'arrow-right', onClick: () => commit(insertColumn(m, col + 1), { row, col: col + 1 }) },
        { label: 'Move column left', icon: 'chevron-left', disabled: col === 0, onClick: () => commit(moveColumn(m, col, col - 1), { row, col: col - 1 }) },
        { label: 'Move column right', icon: 'chevron-right', disabled: col >= m.header.length - 1, onClick: () => commit(moveColumn(m, col, col + 1), { row, col: col + 1 }) },
        { label: 'Delete column', icon: 'trash-2', danger: true, disabled: m.header.length <= 1, onClick: () => commit(deleteColumn(m, col), { row, col: Math.max(0, col - 1) }) },
        { type: 'separator' },
        {
          label: 'Align',
          icon: 'align-left',
          submenu: (['left', 'center', 'right', null] as Align[]).map((a) => ({
            label: a ? a[0].toUpperCase() + a.slice(1) : 'Default',
            checked: m.aligns[col] === a,
            onClick: () => commit(setAlign(m, col, a), { row, col }),
          })),
        },
        { label: 'Sort ascending', icon: 'arrow-down-a-z', onClick: () => commit(sortByColumn(m, col, 'asc'), { row, col }) },
        { label: 'Sort descending', icon: 'arrow-up-z-a', onClick: () => commit(sortByColumn(m, col, 'desc'), { row, col }) },
        { type: 'separator' },
        { label: 'Edit as Markdown', icon: 'code', onClick: () => editSource() },
      ];
      app.ui.menu(items, e);
    };

    const editSource = () => {
      const from = view.posAtDOM(wrap);
      view.dispatch({ selection: { anchor: from + 1 }, effects: [] });
      view.focus();
    };

    const buildCell = (tag: 'th' | 'td', text: string, row: number, col: number): HTMLElement => {
      const cellEl = document.createElement(tag);
      const align = ctl.model.aligns[col];
      if (align) cellEl.style.textAlign = align;
      const editor = cellEl.appendChild(document.createElement('div'));
      editor.className = 'lp-cell';
      editor.contentEditable = 'true';
      editor.spellcheck = view.contentDOM.spellcheck;
      editor.dataset.row = String(row);
      editor.dataset.col = String(col);
      editor.innerHTML = renderCellHtml(text);
      typesetCell(editor, view);
      editor.addEventListener('focus', () => {
        const raw = row < 0 ? ctl.model.header[col] : ctl.model.rows[row]?.[col] ?? '';
        if (editor.textContent !== raw) editor.textContent = raw;
        wrap.classList.add('is-editing');
      });
      editor.addEventListener('blur', () => {
        const raw = row < 0 ? ctl.model.header[col] : ctl.model.rows[row]?.[col] ?? '';
        editor.innerHTML = renderCellHtml(raw);
        typesetCell(editor, view);
        wrap.classList.remove('is-editing');
      });
      editor.addEventListener('input', () => {
        commit(setCell(ctl.model, row, col, (editor.textContent ?? '').replace(/\n/g, ' ')));
      });
      editor.addEventListener('paste', (e) => {
        e.preventDefault();
        const t = e.clipboardData?.getData('text/plain') ?? '';
        document.execCommand('insertText', false, t.replace(/\r?\n/g, ' '));
      });
      editor.addEventListener('keydown', (e) => {
        const cols = ctl.model.header.length;
        const rows = ctl.model.rows.length;
        if (e.key === 'Tab') {
          e.preventDefault();
          if (e.shiftKey) {
            if (col > 0) focusCell(row, col - 1, 'all');
            else if (row >= 0) focusCell(row - 1, cols - 1, 'all');
          } else if (col < cols - 1) focusCell(row, col + 1, 'all');
          else if (row < rows - 1) focusCell(row + 1, 0, 'all');
          else commit(insertRow(ctl.model, rows), { row: rows, col: 0 });
        } else if (e.key === 'Enter' && !e.isComposing) {
          e.preventDefault();
          if (e.shiftKey) {
            if (row >= 0) focusCell(row - 1, col);
          } else if (row < rows - 1) focusCell(row + 1, col);
          else commit(insertRow(ctl.model, rows), { row: rows, col });
        } else if (e.key === 'ArrowUp' && !e.shiftKey) {
          e.preventDefault();
          if (row >= 0) focusCell(row - 1, col);
          else leave(false);
        } else if (e.key === 'ArrowDown' && !e.shiftKey) {
          e.preventDefault();
          if (row < rows - 1) focusCell(row + 1, col);
          else leave(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          leave(true);
        } else if ((e.metaKey || e.ctrlKey) && (e.key === 'z' || e.key === 'y')) {
          // Undo belongs to the document, not the cell.
          e.preventDefault();
          view.focus();
          const cmd = e.key === 'y' || e.shiftKey ? 'redo' : 'undo';
          void import('@codemirror/commands').then((m) => m[cmd](view));
        }
        e.stopPropagation();
      });
      editor.addEventListener('contextmenu', (e) => menu(e, row, col));
      editor.addEventListener('click', (e) => {
        const link = (e.target as HTMLElement).closest<HTMLElement>('a.internal-link, a[href]');
        if (!link || document.activeElement === editor) return;
        e.preventDefault();
        const app = ctxOf(view.state).app;
        const href = link.dataset.href ?? link.getAttribute('href') ?? '';
        if (link.classList.contains('internal-link')) void app?.workspace.openLink(href, ctxOf(view.state).path(), { target: e.metaKey || e.ctrlKey ? 'tab' : 'current' });
        else openExternalUrl(href);
      });
      return cellEl;
    };

    ctl.render = () => {
      table.replaceChildren();
      const m = ctl.model;
      const thead = table.appendChild(document.createElement('thead'));
      const hr = thead.appendChild(document.createElement('tr'));
      m.header.forEach((h, c) => hr.appendChild(buildCell('th', h, -1, c)));
      const tbody = table.appendChild(document.createElement('tbody'));
      m.rows.forEach((r, ri) => {
        const tr = tbody.appendChild(document.createElement('tr'));
        for (let c = 0; c < m.header.length; c++) tr.appendChild(buildCell('td', r[c] ?? '', ri, c));
      });
    };
    ctl.render();

    const addRow = wrap.appendChild(document.createElement('button'));
    addRow.type = 'button';
    addRow.className = 'lp-table-add lp-table-add-row';
    addRow.title = 'Add row';
    addRow.appendChild(lucideIcon('plus', 14));
    addRow.addEventListener('mousedown', (e) => e.preventDefault());
    addRow.addEventListener('click', () => commit(insertRow(ctl.model, ctl.model.rows.length), { row: ctl.model.rows.length, col: 0 }));
    const addCol = wrap.appendChild(document.createElement('button'));
    addCol.type = 'button';
    addCol.className = 'lp-table-add lp-table-add-col';
    addCol.title = 'Add column';
    addCol.appendChild(lucideIcon('plus', 14));
    addCol.addEventListener('mousedown', (e) => e.preventDefault());
    addCol.addEventListener('click', () => commit(insertColumn(ctl.model, ctl.model.header.length), { row: -1, col: ctl.model.header.length }));
    return wrap;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
