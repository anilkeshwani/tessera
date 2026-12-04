import { EditorSelection, type EditorState, type StateCommand, type Transaction } from '@codemirror/state';
import { indentListItems, outdentListItems, parseListLine, indentColumns, listEnter } from '../cm/lists';
import { indentUnit } from '@codemirror/language';
import { spansAt } from './marks';
import { blockTreeAt } from './previewBlocks';

export function openingFence(state: EditorState): string | null {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length !== 1) return null;
  const line = state.doc.lineAt(r.head);
  if (r.head !== line.to) return null;
  const fence = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line.text);
  if (!fence || fence[1][0] === '`' && fence[2].includes('`')) return null;
  for (let node = blockTreeAt(state, r.head).resolveInner(r.head, -1); node.parent; node = node.parent) {
    if (node.name !== 'FencedCode') continue;
    const marks = node.getChildren('CodeMark');
    return marks.length === 1 && state.doc.lineAt(marks[0].from).from === line.from ? fence[1] : null;
  }
  return null;
}

export const paragraphBackspace: StateCommand = ({ state, dispatch }) => {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length !== 1) return false;
  const line = state.doc.lineAt(r.head);
  const list = parseListLine(line.text);
  const prefix = list ? line.text.slice(0, list.contentStart) : /^(?:#{1,6}\s+|(?:\s*>\s?)+)/.exec(line.text)?.[0];
  if (!prefix || r.head !== line.from + prefix.length) return false;
  dispatch(state.update({ changes: { from: line.from, to: r.head }, selection: EditorSelection.cursor(line.from), userEvent: 'delete.block' }));
  return true;
};

export function indentVisualList(outdent = false): StateCommand {
  return ({ state, dispatch }) => {
    const r = state.selection.main;
    const first = state.doc.lineAt(r.from);
    const item = parseListLine(first.text);
    if (!item) return false;
    let last = state.doc.lineAt(r.to);
    const depth = indentColumns(item.indent, state.tabSize);
    for (let n = last.number + 1; n <= state.doc.lines; n++) {
      const line = state.doc.line(n);
      if (!line.text.trim()) break;
      const child = parseListLine(line.text);
      const indent = child?.indent ?? /^[\t ]*/.exec(line.text)![0];
      if (indentColumns(indent, state.tabSize) <= depth) break;
      last = line;
    }
    const expanded = state.update({ selection: EditorSelection.range(first.from, last.to) }).state;
    let result: Transaction | undefined;
    (outdent ? outdentListItems : indentListItems)({ state: expanded, dispatch: (tr) => { result = tr; } });
    if (result) dispatch(state.update({ changes: result.changes, selection: EditorSelection.create([r]).map(result.changes), userEvent: outdent ? 'delete.dedent' : 'input.indent' }));
    return true;
  };
}

export const visualEnter: StateCommand = ({ state, dispatch }) => {
  const r = state.selection.main;
  if (!r.empty || state.selection.ranges.length !== 1) return false;
  const line = state.doc.lineAt(r.head);
  const span = spansAt(state, r.head).find((s) => r.head >= s.start && r.head <= s.end);
  if (span) {
    const next = listEnter(line.text, r.head - line.from, state.facet(indentUnit));
    const newline = next?.kind === 'continue' ? next.insert : '\n';
    if (r.head === span.end) {
      dispatch(state.update({ changes: { from: span.to, insert: newline }, selection: EditorSelection.cursor(span.to + newline.length), userEvent: 'input' }));
    } else if (r.head > span.start && span.name !== 'Link' && span.name !== 'WikiLink') {
      const insert = span.close + newline + span.open;
      dispatch(state.update({ changes: { from: r.head, insert }, selection: EditorSelection.cursor(r.head + insert.length), userEvent: 'input' }));
    } else return false;
    return true;
  }
  if (/^#{1,6}\s/.test(line.text) && r.head === line.to) {
    dispatch(state.update({ changes: { from: r.head, insert: '\n' }, selection: EditorSelection.cursor(r.head + 1), userEvent: 'input' }));
    return true;
  }
  const fence = openingFence(state);
  if (fence) {
    const insert = '\n\n' + fence + '\n';
    dispatch(state.update({ changes: { from: line.to, insert }, selection: EditorSelection.cursor(line.to + insert.length), userEvent: 'input' }));
    return true;
  }
  return false;
};
