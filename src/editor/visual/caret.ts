import { EditorSelection, EditorState, type SelectionRange } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { buildInline } from './previewInline';
import { blockField } from './previewBlocks';
import { BulletWidget, CheckboxWidget, TextWidget } from '../live/widgets';
import { continueMark, markContinuation, spansAt } from './marks';

export interface HiddenRange { from: number; to: number; block?: boolean; content?: boolean }
const CARET_WINDOW = 64;

export function hiddenAt(state: EditorState, pos: number): HiddenRange[] {
  const ranges: HiddenRange[] = [];
  const line = state.doc.lineAt(pos);
  state.field(blockField, false)?.decos.between(line.from, line.to, (from, to) => {
    if (to > from) ranges.push({ from, to, block: true, content: true });
  });
  if (!ranges.some((r) => r.from <= pos && r.to >= pos)) {
    const node = syntaxTree(state).resolveInner(pos, -1);
    if (node.name === 'Paragraph' && pos > node.from && (pos < node.to || pos === state.doc.length || state.sliceDoc(pos, pos + 1) === '\n')) return ranges;
    const from = Math.max(line.from, pos - CARET_WINDOW);
    const to = Math.min(line.to, pos + CARET_WINDOW);
    for (const range of buildInline(state, [{ from, to }]).atomic) {
      if (range.from <= pos && range.to >= pos) {
        const widget = range.value.spec.widget;
        const marker = widget instanceof BulletWidget || widget instanceof CheckboxWidget || widget instanceof TextWidget && (widget.className === 'lp-list-number' || state.sliceDoc(range.from, range.to).includes(']:'));
        ranges.push({ from: range.from, to: range.to, content: !!widget && !marker });
      }
    }
  }
  return ranges.sort((a, b) => a.from - b.from || b.to - a.to);
}

export function safeCaret(state: EditorState, pos: number, direction: number, adjacentParagraph = true): number {
  for (const r of hiddenAt(state, pos)) {
    const edge = pos > r.from && pos < r.to ? direction < 0 ? r.from : r.to : pos;
    // Typing beside a rendered block belongs in the adjacent paragraph, clear of its hidden delimiters.
    if (r.block && adjacentParagraph) {
      if (edge === r.from && edge > 0) {
        const before = state.doc.lineAt(edge - 1);
        if (!before.text.trim()) return before.to;
      }
      if (edge === r.to && edge < state.doc.length) {
        const after = state.doc.lineAt(edge + 1);
        if (!after.text.trim()) return after.from;
      }
    }
    if (edge !== pos) return edge;
    if (!r.block && pos === r.from && state.doc.lineAt(pos).from === pos) return r.to;
  }
  return pos;
}

export const caretFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection && !tr.reconfigured) return tr;
  const state = tr.state;
  let changed = false;
  const ranges = tr.newSelection.ranges.map((r, i) => {
    const old = tr.startState.selection.ranges[i] ?? tr.startState.selection.main;
    const direction = r.head - old.head;
    const head = safeCaret(state, r.head, direction || 1, r.empty);
    const anchor = r.empty ? head : safeCaret(state, r.anchor, r.anchor < r.head ? -1 : 1, false);
    changed ||= head !== r.head || anchor !== r.anchor;
    return EditorSelection.range(anchor, head);
  });
  return changed ? [tr, { selection: EditorSelection.create(ranges, tr.newSelection.mainIndex), sequential: true }] : tr;
});

function step(state: EditorState, r: SelectionRange, dir: -1 | 1): number | null {
  const head = r.head;
  for (const hidden of hiddenAt(state, head)) {
    if (dir > 0 && head >= hidden.from && head < hidden.to) return hidden.to;
    if (dir < 0 && head > hidden.from && head <= hidden.to) return hidden.from;
  }
  return null;
}

export function stepOverSyntax(view: EditorView, dir: -1 | 1, select = false): boolean {
  if (view.composing) return false;
  if (dir > 0 && !select && view.state.field(markContinuation)) {
    view.dispatch({ effects: continueMark.of(null) });
    return true;
  }
  let handled = false;
  const ranges = view.state.selection.ranges.map((r) => {
    if (!r.empty && !select) return r;
    const pos = step(view.state, r, dir);
    if (pos === null) return r;
    handled = true;
    return select ? EditorSelection.range(r.anchor, pos) : EditorSelection.cursor(pos);
  });
  if (!handled) return false;
  view.dispatch({ selection: EditorSelection.create(ranges, view.state.selection.mainIndex), userEvent: 'select', scrollIntoView: true });
  return true;
}

export function deleteVisual(view: EditorView, dir: -1 | 1): boolean {
  if (view.composing) return false;
  const state = view.state;
  const result = state.changeByRange((range) => {
    if (!range.empty) return { changes: { from: range.from, to: range.to }, range: EditorSelection.cursor(range.from) };
    let head = range.head;
    for (const h of hiddenAt(state, head)) {
      if (h.content && (dir < 0 && head === h.to || dir > 0 && head === h.from)) {
        return { changes: { from: h.from, to: h.to }, range: EditorSelection.cursor(h.from) };
      }
      if (h.block) continue;
      if (dir < 0 && head === h.to) head = h.from;
      if (dir > 0 && head === h.from) head = h.to;
    }
    if (head === 0 && dir < 0 || head === state.doc.length && dir > 0) return { range };
    const target = view.moveByChar(EditorSelection.cursor(head), dir > 0).head;
    const from = Math.min(head, target);
    const to = Math.max(head, target);
    return { changes: { from, to }, range: EditorSelection.cursor(dir < 0 ? from : range.head) };
  });
  view.dispatch(state.update(result, { userEvent: dir < 0 ? 'delete.backward' : 'delete.forward', scrollIntoView: true }));
  return true;
}

export function markActive(state: EditorState, open: string): boolean {
  const r = state.selection.main;
  return spansAt(state, r.from, r.to).some((s) => s.open === open && r.from >= s.start && r.to <= s.end);
}
