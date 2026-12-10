import type { RichTextApi, TextCommand, TextState } from '../protocolAreas';
import { ctx, requireEditable } from './ctx';
import { safeLink } from './sanitize';

const blockTags = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote']);
const formatSelector = [...blockTags].join(',');
const blockSelector = formatSelector + ',div,li,td,th';
const emptyState: TextState = {
  editing: false,
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  subscript: false,
  superscript: false,
  orderedList: false,
  unorderedList: false,
  block: 'p',
  justify: false,
  inTable: false,
  html: false,
  source: false,
};

const toggleCommands = {
  bold: 'bold',
  italic: 'italic',
  underline: 'underline',
  strikethrough: 'strikeThrough',
  subscript: 'subscript',
  superscript: 'superscript',
  orderedList: 'insertOrderedList',
  unorderedList: 'insertUnorderedList',
  justify: 'justifyFull',
} as const;

const browserCommands = {
  ...toggleCommands,
  indent: 'indent',
  outdent: 'outdent',
  removeFormat: 'removeFormat',
  horizontalRule: 'insertHorizontalRule',
} as const;

let savedCaret: { editor: HTMLElement; cell: unknown; range: Range } | undefined;

function activeEditor(): HTMLElement | undefined {
  const editor = ctx.graph?.cellEditor;
  return editor?.editingCell && editor.textarea instanceof HTMLElement ? editor.textarea : undefined;
}

function inside(editor: HTMLElement, range: Range | undefined): range is Range {
  return !!range && editor.contains(range.commonAncestorContainer);
}

function currentRange(editor: HTMLElement): Range | undefined {
  const selection = document.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
  return inside(editor, range) ? range : undefined;
}

function rememberCaret(): void {
  const editor = activeEditor();
  if (!editor) {
    savedCaret = undefined;
    return;
  }
  const range = currentRange(editor);
  if (range) savedCaret = { editor, cell: ctx.graph.cellEditor.editingCell, range: range.cloneRange() };
}

document.addEventListener('selectionchange', rememberCaret);

function rememberedRange(editor: HTMLElement): Range | undefined {
  const saved = savedCaret;
  return saved?.editor === editor && saved.cell === ctx.graph.cellEditor.editingCell && inside(editor, saved.range)
    ? saved.range
    : undefined;
}

function restoreCaret(editor: HTMLElement): void {
  const current = currentRange(editor);
  if (current && document.activeElement === editor && document.hasFocus()) return;
  const range = (rememberedRange(editor) ?? current)?.cloneRange();
  editor.focus();
  const selection = document.getSelection();
  if (!selection) throw new Error('The label selection is unavailable.');
  if (range) {
    selection.removeAllRanges();
    selection.addRange(range);
  } else if (!currentRange(editor)) {
    selection.collapse(editor, editor.childNodes.length);
  }
}

function editingElement(editor: HTMLElement): Element {
  const range = currentRange(editor) ?? rememberedRange(editor);
  if (!range) return editor;
  const start = range.startContainer;
  const node = start instanceof Element ? start.childNodes[range.startOffset] ?? start : start;
  return (node instanceof Element ? node : node.parentElement) ?? editor;
}

function within<T extends Element>(editor: HTMLElement, node: Element, selector: string): T | null {
  const element = node.closest(selector);
  return element && editor.contains(element) ? element as T : null;
}

function tableAtCaret(editor: HTMLElement, node: Element): HTMLTableElement | null {
  const table = within<HTMLTableElement>(editor, node, 'table');
  const range = currentRange(editor) ?? rememberedRange(editor);
  return table && inside(table, range) ? table : null;
}

function textState(): TextState {
  const editor = activeEditor();
  if (!editor) return { ...emptyState };
  const html = ctx.graph.cellEditor.isContentEditing() === true;
  const source = html && ctx.graph.cellEditor.codeViewMode === true;
  const state = { ...emptyState, editing: true, html, source };
  if (html && !source) {
    const node = editingElement(editor);
    state.block = within(editor, node, formatSelector)?.localName ?? 'p';
    state.inTable = !!tableAtCaret(editor, node);
    if (currentRange(editor)) {
      for (const key of Object.keys(toggleCommands) as (keyof typeof toggleCommands)[]) {
        state[key] = document.queryCommandState(toggleCommands[key]);
      }
    }
  }
  return state;
}

function numberValue(value: string | undefined, min: number, max: number): number {
  const number = typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  if (!Number.isFinite(number) || number < min || number > max) {
    throw new Error(`Enter a number from ${min} to ${max}.`);
  }
  return number;
}

function colorValue(value: string | undefined): string {
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error('Enter a color in #rrggbb format.');
  return value;
}

function linkValue(value: string | undefined): string {
  const link = safeLink(value);
  if (!link || !/^(?:https?:|mailto:|\[\[)/i.test(link) || /[\u0000-\u001f\u007f]/.test(link)) {
    throw new Error('Enter an HTTP, HTTPS or mailto URL or a wikilink.');
  }
  return link;
}

function insertLink(editor: HTMLElement, value: string | undefined): void {
  const href = linkValue(value);
  const link = within(editor, editingElement(editor), 'a[href]');
  if (link && currentRange(editor)?.collapsed) ctx.graph.selectNode(link);
  ctx.graph.insertLink(href);
}

function insertTable(editor: HTMLElement, value: string | undefined): void {
  const dimensions = typeof value === 'string' && /^(\d{1,2})\s*,\s*(\d{1,2})$/.exec(value.trim());
  if (!dimensions) throw new Error('Enter rows and columns as two numbers from 1 to 20.');
  const rows = numberValue(dimensions[1], 1, 20);
  const cols = numberValue(dimensions[2], 1, 20);
  const existing = new Set(editor.querySelectorAll('table'));
  const row = '<tr>' + '<td><br></td>'.repeat(cols) + '</tr>';
  ctx.graph.pasteHtmlAtCaret('<table><tbody>' + row.repeat(rows) + '</tbody></table>');
  const table = [...editor.querySelectorAll('table')].find((candidate) => !existing.has(candidate));
  const firstCell = table?.rows[0]?.cells[0];
  if (firstCell) document.getSelection()?.collapse(firstCell, 0);
}

type TableCommand = Extract<TextCommand, `table${string}`>;

function editTable(editor: HTMLElement, cmd: TableCommand, value: string | undefined): void {
  const node = editingElement(editor);
  const table = tableAtCaret(editor, node);
  if (!table) throw new Error('Place the caret in a table.');
  const cell = within<HTMLTableCellElement>(table, node, 'td, th');
  const row = within<HTMLTableRowElement>(table, node, 'tr');
  const body = table.tBodies[0];
  switch (cmd) {
    case 'tableBorderColor': {
      const color = colorValue(value);
      const target = cell ?? table;
      target.setAttribute('border', '1');
      target.style.border = `1px solid ${color}`;
      target.style.borderCollapse = 'collapse';
      return;
    }
    case 'tableBackgroundColor':
      (cell ?? table).style.backgroundColor = colorValue(value);
      return;
    case 'tableSpacing':
      table.setAttribute('cellpadding', String(numberValue(value, 0, 100)));
      return;
    case 'tableAlign':
      if (value !== 'left' && value !== 'center' && value !== 'right') throw new Error('Choose left, center or right alignment.');
      table.setAttribute('align', value);
      return;
  }

  // The stock helpers index the first tbody, even when the caret is in a different section.
  if (!body || !row || row.parentElement !== body || !cell) throw new Error('Place the caret in a table body cell.');
  const rowIndex = row.sectionRowIndex;
  const colIndex = cell.cellIndex;
  switch (cmd) {
    case 'tableInsertRowBefore':
    case 'tableInsertRowAfter':
      if ([...body.rows[0].cells].some((item) => {
        const span = item.getAttribute('colspan');
        return span !== null && (!/^\d{1,4}$/.test(span) || Number(span) < 1 || Number(span) > 1000);
      })) throw new Error('The table has an invalid column span.');
      ctx.graph.insertRow(table, rowIndex + Number(cmd === 'tableInsertRowAfter'));
      break;
    case 'tableDeleteRow':
      ctx.graph.deleteRow(table, rowIndex);
      break;
    case 'tableInsertColumnBefore':
    case 'tableInsertColumnAfter': {
      const index = colIndex + Number(cmd === 'tableInsertColumnAfter');
      if ([...body.rows].some((item) => item.cells.length < index)) throw new Error('The table rows have different column counts.');
      ctx.graph.insertColumn(table, index);
      break;
    }
    case 'tableDeleteColumn':
      ctx.graph.deleteColumn(table, colIndex);
      break;
  }
  if (!editor.contains(cell)) {
    const nextRow = body.rows[Math.min(rowIndex, body.rows.length - 1)];
    const nextCell = nextRow?.cells[Math.min(colIndex, nextRow.cells.length - 1)];
    if (nextCell) document.getSelection()?.collapse(nextCell, 0);
    else {
      const range = document.createRange();
      range.setStartAfter(table);
      range.collapse(true);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
    }
  }
}

function styleBlock(editor: HTMLElement, cmd: 'lineHeight' | 'blockPadding' | 'blockMargin', value: string | undefined): void {
  const amount = cmd === 'lineHeight' ? numberValue(value, 50, 400) : numberValue(value, 0, 100);
  let block = within<HTMLElement>(editor, editingElement(editor), blockSelector);
  if (!block || block === editor || block.hasAttribute('data-shape-inside-wrapper')) {
    document.execCommand('formatBlock', false, '<div>');
    block = within<HTMLElement>(editor, editingElement(editor), 'div');
  }
  if (!block || block === editor || block.hasAttribute('data-shape-inside-wrapper')) {
    throw new Error('The label has no editable block.');
  }
  if (cmd === 'lineHeight') block.style.lineHeight = `${amount}%`;
  else if (cmd === 'blockPadding') block.style.padding = `${amount}px`;
  else block.style.margin = `${amount}px`;
}

function toggleSource(): void {
  const { graph, ui } = ctx;
  if (!graph.cellEditor.isContentEditing()) {
    const cell = graph.cellEditor.editingCell;
    graph.model.beginUpdate();
    try {
      ui.actions.get('formattedText').funct();
    } finally {
      graph.model.endUpdate();
    }
    graph.startEditingAtCell(cell);
  }
  graph.cellEditor.toggleViewMode();
}

function textCommand(cmd: TextCommand, value?: string): TextState {
  requireEditable();
  if (typeof cmd !== 'string') throw new Error('Unknown text command.');
  if (value !== undefined && typeof value !== 'string') throw new Error('Expected a text command value.');
  const editor = activeEditor();
  if (!editor) throw new Error('Start editing a label first.');
  if (cmd !== 'toggleSource' && (!ctx.graph.cellEditor.isContentEditing() || ctx.graph.cellEditor.codeViewMode)) {
    throw new Error('Switch to formatted text to use this command.');
  }
  restoreCaret(editor);

  if (Object.hasOwn(browserCommands, cmd)) {
    if (value !== undefined) throw new Error('This text command takes no value.');
    document.execCommand(browserCommands[cmd as keyof typeof browserCommands]);
  } else {
    switch (cmd) {
      case 'toggleSource':
        if (value !== undefined) throw new Error('This text command takes no value.');
        toggleSource();
        break;
      case 'block':
        if (value === undefined || !blockTags.has(value)) throw new Error('Choose a supported text block.');
        document.execCommand('formatBlock', false, `<${value}>`);
        break;
      case 'lineHeight':
      case 'blockPadding':
      case 'blockMargin':
        styleBlock(editor, cmd, value);
        break;
      case 'link':
        insertLink(editor, value);
        break;
      case 'table':
        insertTable(editor, value);
        break;
      case 'tableInsertRowBefore':
      case 'tableInsertRowAfter':
      case 'tableDeleteRow':
      case 'tableInsertColumnBefore':
      case 'tableInsertColumnAfter':
      case 'tableDeleteColumn':
        if (value !== undefined) throw new Error('This text command takes no value.');
        editTable(editor, cmd, value);
        break;
      case 'tableBorderColor':
      case 'tableBackgroundColor':
      case 'tableSpacing':
      case 'tableAlign':
        editTable(editor, cmd, value);
        break;
      default:
        throw new Error('Unknown text command.');
    }
  }
  rememberCaret();
  return textState();
}

export const richTextApi: RichTextApi = { textState, textCommand };
