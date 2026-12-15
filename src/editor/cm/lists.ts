import { EditorSelection, type ChangeSpec, type EditorState, type Line, type StateCommand } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';
import { getIndentUnit, indentUnit, syntaxTree } from '@codemirror/language';

/** One parsed list or blockquote line. Columns are offsets into the line text. */
export interface ListLine {
  /** Blockquote prefix such as "> " or "> > ", possibly empty. */
  quote: string;
  /** Whitespace before the marker. */
  indent: string;
  /** "-", "*", "+", or the number for ordered items. */
  bullet: string;
  ordered: boolean;
  /** "." or ")" for ordered items, "" otherwise. */
  delim: string;
  /** Whitespace after the marker. */
  gap: string;
  /** Task status character, or null when the item is not a task. */
  task: string | null;
  /** Column where the item's text begins (after marker and checkbox). */
  contentStart: number;
  /** Text after `contentStart`. */
  content: string;
}

const QUOTE_RE = /^((?:[ \t]{0,3}>[ \t]?)*)/;
const ITEM_RE = /^([ \t]*)([-*+]|\d{1,9})([.)]?)([ \t]+|$)(\[(.)\][ \t]+|\[(.)\]$)?/;

/** Parses a list item line, including items inside blockquotes. Null for other lines. */
export function parseListLine(text: string): ListLine | null {
  const quote = QUOTE_RE.exec(text)![1];
  const rest = text.slice(quote.length);
  const m = ITEM_RE.exec(rest);
  if (!m) return null;
  const ordered = /\d/.test(m[2]);
  if (ordered && !m[3]) return null;
  if (!ordered && m[3]) return null;
  // "---" or "***" is a horizontal rule, not an empty bullet.
  if (!ordered && /^\s*([-*+])(\s*\1){2,}\s*$/.test(rest)) return null;
  const task = m[6] ?? m[7] ?? null;
  const contentStart = quote.length + m[0].length;
  return { quote, indent: m[1], bullet: m[2], ordered, delim: m[3], gap: m[4] || ' ', task, contentStart, content: text.slice(contentStart) };
}

/** Width of leading whitespace in columns. */
export function indentColumns(ws: string, tabSize: number): number {
  let col = 0;
  for (const ch of ws) col = ch === '\t' ? col + tabSize - (col % tabSize) : col + 1;
  return col;
}

/** Marker text for the next item after `item`. */
export function nextMarker(item: ListLine): string {
  const bullet = item.ordered ? `${Number(item.bullet) + 1}${item.delim}` : item.bullet;
  const task = item.task !== null ? '[ ] ' : '';
  return `${item.quote}${item.indent}${bullet}${item.gap.includes('\t') ? item.gap : ' '}${task}`;
}

export type EnterResult =
  | { kind: 'continue'; insert: string }
  | { kind: 'replace-line'; text: string };

/**
 * What Enter does at column `col` of a list or quote line. Null means "not handled": the caller
 * falls back to a plain newline.
 */
export function listEnter(text: string, col: number, indentUnitText: string): EnterResult | null {
  const item = parseListLine(text);
  if (!item) {
    const quote = QUOTE_RE.exec(text)![1];
    if (!quote || col < quote.length) return null;
    if (text.slice(quote.length).trim() === '') {
      // Enter on an empty quote line leaves the quote.
      const shorter = quote.replace(/>[ \t]?$/, '').replace(/[ \t]+$/, '');
      return { kind: 'replace-line', text: shorter ? `${shorter} ` : '' };
    }
    return { kind: 'continue', insert: '\n' + quote };
  }
  if (col < item.contentStart) return null;
  if (item.content.trim() === '') {
    if (item.indent.length > 0) {
      const unit = indentUnitText;
      const indent = item.indent.startsWith(unit) ? item.indent.slice(unit.length) : item.indent.replace(/^(\t| {1,4})/, '');
      const bullet = item.ordered ? `1${item.delim}` : item.bullet;
      const task = item.task !== null ? '[ ] ' : '';
      return { kind: 'replace-line', text: `${item.quote}${indent}${bullet} ${task}` };
    }
    return { kind: 'replace-line', text: item.quote.replace(/[ \t]+$/, '') ? item.quote : '' };
  }
  return { kind: 'continue', insert: '\n' + nextMarker(item) };
}

/**
 * Renumbers the ordered list that contains line `lineNo` (1-based), at that line's indent.
 * Returns changes for lines whose number differs.
 */
export function renumberChanges(state: EditorState, lineNo: number, startAtOne = false): ChangeSpec[] {
  const doc = state.doc;
  const tabSize = state.tabSize;
  const base = parseListLine(doc.line(lineNo).text);
  if (!base || !base.ordered) return [];
  const level = indentColumns(base.indent, tabSize);
  const sameList = (l: Line): 'item' | 'child' | 'blank' | 'end' => {
    if (!l.text.trim()) return 'blank';
    const it = parseListLine(l.text);
    if (it && it.quote === base.quote) {
      const lv = indentColumns(it.indent, tabSize);
      if (lv === level) return it.ordered ? 'item' : 'end';
      if (lv > level) return 'child';
      return 'end';
    }
    const ws = /^[ \t]*/.exec(l.text.slice(base.quote.length))![0];
    return indentColumns(ws, tabSize) > level ? 'child' : 'end';
  };
  let first = lineNo;
  for (let n = lineNo - 1; n >= 1; n--) {
    const k = sameList(doc.line(n));
    if (k === 'end') break;
    if (k === 'item') first = n;
    if (k === 'blank' && n > 1 && sameList(doc.line(n - 1)) === 'end') break;
  }
  const changes: ChangeSpec[] = [];
  let num = startAtOne ? 1 : Number(parseListLine(doc.line(first).text)!.bullet);
  for (let n = first; n <= doc.lines; n++) {
    const l = doc.line(n);
    const k = sameList(l);
    if (k === 'end') break;
    if (k === 'blank') {
      if (n < doc.lines && sameList(doc.line(n + 1)) === 'end') break;
      continue;
    }
    if (k !== 'item') continue;
    const it = parseListLine(l.text)!;
    const want = String(num++);
    if (it.bullet !== want) {
      const at = l.from + it.quote.length + it.indent.length;
      changes.push({ from: at, to: at + it.bullet.length, insert: want });
    }
  }
  return changes;
}

function inCode(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'BlockMath' || n.name === 'Frontmatter' || n.name === 'CommentBlock') return true;
  }
  return false;
}

/** Enter: continue lists, tasks and quotes; exit or outdent on an empty item; renumber. */
export const insertNewlineContinueList: StateCommand = ({ state, dispatch }) => {
  const unit = state.facet(indentUnit);
  let handled = true;
  const renumberLines: number[] = [];
  const tr = state.changeByRange((range) => {
    if (!range.empty || inCode(state, range.head)) {
      handled = false;
      return { range };
    }
    const line = state.doc.lineAt(range.head);
    const res = listEnter(line.text, range.head - line.from, unit);
    if (!res) {
      handled = false;
      return { range };
    }
    if (res.kind === 'replace-line') {
      return { changes: { from: line.from, to: line.to, insert: res.text }, range: EditorSelection.cursor(line.from + res.text.length) };
    }
    // Trailing spaces before the split point would dangle at the end of the previous line.
    let from = range.head;
    while (from > line.from && line.text[from - line.from - 1] === ' ' && from - line.from > (parseListLine(line.text)?.contentStart ?? 0)) from--;
    renumberLines.push(line.number + 1);
    return { changes: { from, to: range.head, insert: res.insert }, range: EditorSelection.cursor(from + res.insert.length) };
  });
  if (!handled) return false;
  let next = state.update(tr, { scrollIntoView: true, userEvent: 'input' });
  const extra: ChangeSpec[] = [];
  for (const n of renumberLines) if (n <= next.state.doc.lines) extra.push(...renumberChanges(next.state, n));
  if (extra.length) {
    const second = next.state.update({ changes: extra });
    next = state.update({ changes: tr.changes.compose(second.changes), selection: tr.selection?.map(second.changes), scrollIntoView: true, userEvent: 'input' });
  }
  dispatch(next);
  return true;
};

function selectedLines(state: EditorState): Line[] {
  const seen = new Set<number>();
  const out: Line[] = [];
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      out.push(state.doc.line(n));
    }
  }
  return out;
}

/** Tab on list lines: indent whole items. Returns false when no selected line is a list item. */
export const indentListItems: StateCommand = ({ state, dispatch }) => {
  const lines = selectedLines(state);
  if (!lines.some((l) => parseListLine(l.text))) return false;
  const unit = state.facet(indentUnit);
  const changes: ChangeSpec[] = lines.map((l) => {
    const quote = QUOTE_RE.exec(l.text)![1];
    return { from: l.from + quote.length, insert: unit };
  });
  const tr = state.update({ changes, userEvent: 'input.indent' });
  const after = tr.state;
  const re: ChangeSpec[] = [];
  for (const l of lines) {
    const n = l.number;
    re.push(...renumberChanges(after, n, true));
    if (n > 1) re.push(...renumberChanges(after, n - 1));
  }
  if (!re.length) {
    dispatch(tr);
    return true;
  }
  const second = after.update({ changes: dedupe(re) });
  dispatch(state.update({ changes: tr.changes.compose(second.changes), selection: tr.selection?.map(second.changes), userEvent: 'input.indent' }));
  return true;
};

/** Shift-Tab on list lines: outdent whole items. */
export const outdentListItems: StateCommand = ({ state, dispatch }) => {
  const lines = selectedLines(state);
  if (!lines.some((l) => parseListLine(l.text))) return false;
  const unitCols = getIndentUnit(state);
  const changes: ChangeSpec[] = [];
  for (const l of lines) {
    const quote = QUOTE_RE.exec(l.text)![1];
    const ws = /^[ \t]*/.exec(l.text.slice(quote.length))![0];
    if (!ws) continue;
    let remove = 0;
    let cols = 0;
    while (remove < ws.length && cols < unitCols) {
      cols += ws[remove] === '\t' ? state.tabSize : 1;
      remove++;
    }
    changes.push({ from: l.from + quote.length, to: l.from + quote.length + remove });
  }
  if (!changes.length) return true;
  const tr = state.update({ changes, userEvent: 'delete.dedent' });
  const re: ChangeSpec[] = [];
  for (const l of lines) re.push(...renumberChanges(tr.state, l.number));
  if (!re.length) {
    dispatch(tr);
    return true;
  }
  const second = tr.state.update({ changes: dedupe(re) });
  dispatch(state.update({ changes: tr.changes.compose(second.changes), selection: tr.selection?.map(second.changes), userEvent: 'delete.dedent' }));
  return true;
};

function dedupe(changes: ChangeSpec[]): ChangeSpec[] {
  const seen = new Set<number>();
  return changes.filter((c) => {
    const from = (c as { from: number }).from;
    if (seen.has(from)) return false;
    seen.add(from);
    return true;
  });
}

/** Backspace right after a list marker removes the marker (and checkbox), keeping the text. */
export const deleteListMarker: StateCommand = ({ state, dispatch }) => {
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(sel.head);
  const item = parseListLine(line.text);
  if (!item || sel.head - line.from !== item.contentStart) return false;
  const markerFrom = line.from + item.quote.length + item.indent.length;
  if (item.task !== null) {
    // First Backspace turns a task back into a plain item.
    const boxFrom = markerFrom + item.bullet.length + item.delim.length + item.gap.length;
    dispatch(state.update({ changes: { from: boxFrom, to: line.from + item.contentStart }, userEvent: 'delete' }));
    return true;
  }
  dispatch(state.update({ changes: { from: markerFrom, to: line.from + item.contentStart }, userEvent: 'delete' }));
  return true;
};

/**
 * Moves each cursor to where a list item's text starts, after the marker and any task box, so the
 * text can be selected without them. From there it goes on to the line start. False on lines that
 * are not list items and on the later rows of a wrapped line, where the default applies.
 */
function listLineStart(view: EditorView, extend: boolean): boolean {
  let handled = false;
  const selection = EditorSelection.create(
    view.state.selection.ranges.map((r) => {
      const line = view.state.doc.lineAt(r.head);
      const item = parseListLine(line.text);
      if (!item || view.moveToLineBoundary(r, false).head !== line.from) return r;
      handled = true;
      const text = line.from + item.contentStart;
      const head = r.head === text ? line.from : text;
      return extend ? EditorSelection.range(r.anchor, head) : EditorSelection.cursor(head);
    }),
    view.state.selection.mainIndex,
  );
  if (!handled) return false;
  view.dispatch({ selection, scrollIntoView: true, userEvent: 'select' });
  return true;
}

export const cursorListLineStart: Command = (view) => listLineStart(view, false);
export const selectListLineStart: Command = (view) => listLineStart(view, true);
