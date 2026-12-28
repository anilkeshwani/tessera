import { ChangeSet, EditorSelection, EditorState, RangeSet, RangeValue, StateEffect, StateField, Transaction, type ChangeSpec, type StateCommand } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { isItalicMarker, italicMarkerFor } from '../cm/italic';

export interface MarkSpan {
  from: number;
  to: number;
  start: number;
  end: number;
  open: string;
  close: string;
  name: string;
}

const NAMES = new Set(['Emphasis', 'StrongEmphasis', 'Strikethrough', 'Highlight', 'InlineCode', 'Link', 'WikiLink', 'Tag', 'InlineFootnote']);
const MARKS = new Set(['EmphasisMark', 'StrikethroughMark', 'HighlightMark', 'CodeMark', 'FootnoteMark']);
const CONTINUED_MARKS = new Set(['Emphasis', 'StrongEmphasis', 'Strikethrough', 'Highlight', 'InlineCode']);

export function spanOf(state: EditorState, node: SyntaxNode): MarkSpan | null {
  if (!NAMES.has(node.name)) return null;
  let start: number;
  let end: number;
  if (node.name === 'Tag') {
    start = node.from + 1;
    end = node.to;
  } else if (node.name === 'WikiLink') {
    const text = node.getChild('WikiLinkAlias') ?? node.getChild('WikiLinkTarget');
    if (!text) return null;
    start = text.from;
    end = text.to;
  } else if (node.name === 'Link') {
    const marks = node.getChildren('LinkMark');
    if (marks.length < 2) return null;
    start = marks[0].to;
    end = marks[1].from;
  } else {
    const a = node.firstChild;
    const b = node.lastChild;
    if (!a || !b || a === b || !MARKS.has(a.name) || !MARKS.has(b.name)) return null;
    start = a.to;
    end = b.from;
  }
  return { from: node.from, to: node.to, start, end, open: state.sliceDoc(node.from, start), close: state.sliceDoc(end, node.to), name: node.name };
}

export function spansAt(state: EditorState, from: number, to = from): MarkSpan[] {
  const spans: MarkSpan[] = [];
  const tree = syntaxTree(state);
  if (from === to) {
    for (const side of [-1, 1] as const) for (let node: SyntaxNode | null = tree.resolveInner(from, side); node; node = node.parent) {
      const span = spanOf(state, node);
      if (span && !spans.some((s) => s.from === span.from && s.to === span.to && s.name === span.name)) spans.push(span);
    }
    return spans.sort((a, b) => a.from - b.from || b.to - a.to);
  }
  tree.iterate({ from, to, enter(ref) {
    const span = spanOf(state, ref.node);
    if (span) spans.push(span);
  } });
  return spans;
}

interface PendingMark { open: string; close: string; off: boolean }
export const setPendingMarks = StateEffect.define<readonly PendingMark[]>();
export const pendingMarks = StateField.define<readonly PendingMark[]>({
  create: () => [],
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setPendingMarks)) return effect.value;
    if (tr.docChanged || tr.selection || tr.isUserEvent('undo') || tr.isUserEvent('redo')) return [];
    return value;
  },
});

interface Continuation { closeFrom: number; close: string; at: number }
export const continueMark = StateEffect.define<Continuation | null>();
export const markContinuation = StateField.define<Continuation | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(continueMark)) return effect.value;
    return tr.docChanged || tr.selection ? null : value;
  },
});

/** For italic, `open` is the preferred marker and a span written with either one is matched. */
export function visualWrap(open: string, close = open): StateCommand {
  return ({ state, dispatch }) => {
    const italic = isItalicMarker(open) && close === open;
    const matches = (s: MarkSpan) => italic ? s.name === 'Emphasis' : s.open === open && s.close === close;
    const marker = (from: number, to: number) => italicMarkerFor(state.sliceDoc(Math.max(0, from - 2), from), state.sliceDoc(to, to + 2), open);
    if (state.selection.ranges.length > 1 && !state.selection.main.empty) {
      const seen = new Set<number>();
      const overlap = state.selection.ranges.some((r) => {
        const span = spansAt(state, r.from, r.to).find((s) => matches(s) && r.from >= s.start && r.to <= s.end);
        if (!span) return false;
        if (seen.has(span.from)) return true;
        seen.add(span.from);
        return false;
      });
      if (overlap) {
        const selected = state.update({ selection: EditorSelection.create([state.selection.main]) }).state;
        return visualWrap(open, close)({ state: selected, dispatch: (tr) => dispatch(state.update({ changes: tr.changes, selection: tr.newSelection, effects: tr.effects, userEvent: 'input.format' })) });
      }
    }
    if (state.selection.main.empty) {
      const r = state.selection.main;
      const continuation = state.field(markContinuation);
      if (continuation?.at === r.head && (italic ? isItalicMarker(continuation.close) : continuation.close === close)) {
        dispatch(state.update({ effects: [continueMark.of(null), setPendingMarks.of([])] }));
        return true;
      }
      const existing = spansAt(state, r.head).find((s) => matches(s) && r.head >= s.start && r.head <= s.end);
      const pending = state.field(pendingMarks);
      const same = (m: PendingMark) => italic ? isItalicMarker(m.open) : m.open === open;
      const active = pending.find(same);
      const next = pending.filter((m) => !same(m));
      if (!active) {
        const added = existing ?? (italic ? { open: marker(r.head, r.head), close: marker(r.head, r.head) } : { open, close });
        next.push({ open: added.open, close: added.close, off: !!existing });
      }
      dispatch(state.update({ selection: EditorSelection.cursor(r.head), effects: setPendingMarks.of(next) }));
      return true;
    }
    const changes = state.changeByRange((range) => {
      const span = spansAt(state, range.from, range.to).find((s) => matches(s) && range.from >= s.from && range.to <= s.to);
      if (span) {
        const from = Math.max(span.start, range.from);
        const to = Math.min(span.end, range.to);
        // Splitting `_` italics inside a word would leave markers that no longer emphasize.
        const intraword = span.open === '_' && [from, to].some((p) => p > span.start && p < span.end
          && italicMarkerFor(state.sliceDoc(p - 2, p), '', '_') === '*' && italicMarkerFor('', state.sliceDoc(p, p + 2), '_') === '*');
        const [o, c] = intraword ? ['*', '*'] : [span.open, span.close];
        const changes = [
          from === span.start ? { from: span.from, to: span.start, insert: '' } : { from, insert: c },
          to === span.end ? { from: span.end, to: span.to, insert: '' } : { from: to, insert: o },
        ];
        if (intraword && from > span.start) changes.unshift({ from: span.from, to: span.start, insert: o });
        if (intraword && to < span.end) changes.push({ from: span.end, to: span.to, insert: c });
        const mapped = state.changes(changes);
        return { changes, range: EditorSelection.range(mapped.mapPos(from, 1), mapped.mapPos(to, -1)) };
      }
      const text = state.sliceDoc(range.from, range.to);
      const lead = /^\s*/.exec(text)![0].length;
      const trail = /\s*$/.exec(text)![0].length;
      if (lead + trail === text.length) return { range };
      const from = range.from + lead;
      const to = range.to - trail;
      const [o, c] = italic ? [marker(from, to), marker(from, to)] : [open, close];
      return { changes: [{ from, insert: o }, { from: to, insert: c }], range: EditorSelection.range(from + o.length, to + o.length) };
    });
    dispatch(state.update(changes, { userEvent: 'input.format', scrollIntoView: true }));
    return true;
  };
}

/** Repairs only wrappers touched by a user deletion; remote edits and undo keep their exact changes. */
export const markInput = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.isUserEvent('undo') || tr.isUserEvent('redo')) return tr;
  const state = tr.startState;
  const pending = state.field(pendingMarks);
  const typing = tr.isUserEvent('input.type') || tr.isUserEvent('input.paste');
  const continuation = state.field(markContinuation);
  if (typing && continuation && state.selection.ranges.length === 1 && state.selection.main.empty) {
    let inserted = '';
    let count = 0;
    let at = -1;
    tr.changes.iterChanges((from, to, _a, _b, text) => { count++; if (from === to) { at = from; inserted = text.toString(); } });
    if (count === 1 && at === continuation.at && inserted && !inserted.includes('\n')) {
      const content = inserted.trimEnd();
      const tail = inserted.slice(content.length);
      if (!content) return [tr, { effects: continueMark.of({ ...continuation, at: at + inserted.length }), sequential: true }];
      const prefix = pending.filter((m) => !m.off).map((m) => m.open).join('');
      const close = pending.filter((m) => !m.off).map((m) => m.close).reverse().join('') + continuation.close;
      const closeFrom = at - continuation.close.length + prefix.length + content.length;
      const head = closeFrom + (tail ? close.length + tail.length : 0);
      return {
        changes: [{ from: continuation.closeFrom, to: continuation.closeFrom + continuation.close.length }, { from: at, insert: prefix + content + close + tail }],
        selection: EditorSelection.cursor(head), effects: continueMark.of(tail ? { closeFrom, close, at: head } : null), userEvent: 'input.type',
      };
    }
  }
  if (typing && pending.length && state.selection.ranges.length === 1 && state.selection.main.empty) {
    const edits: { from: number; to: number; insert: string }[] = [];
    tr.changes.iterChanges((from, to, _a, _b, text) => edits.push({ from, to, insert: text.toString() }));
    if (edits.length === 1 && /^ +$/.test(edits[0].insert)) return [tr, { effects: setPendingMarks.of(pending), sequential: true }];
    if (edits.length === 1 && edits[0].insert && !edits[0].insert.includes('\n')) {
      const edit = edits[0];
      let prefix = '';
      let suffix = '';
      let caretExtra = 0;
      for (const mark of pending) {
        if (!mark.off) {
          prefix += mark.open;
          suffix = mark.close + suffix;
          caretExtra += mark.open.length;
        } else {
          const span = spansAt(state, edit.from).find((s) => s.open === mark.open && edit.from >= s.start && edit.to <= s.end);
          if (!span) continue;
          if (edit.from === span.start) edit.from = span.from;
          else { prefix = mark.close + prefix; caretExtra += mark.close.length; }
          if (edit.to === span.end) edit.to = span.to;
          else suffix += mark.open;
        }
      }
      const content = edit.insert.trimEnd();
      const tail = edit.insert.slice(content.length);
      const head = edit.from + caretExtra + content.length + (tail ? suffix.length + tail.length : 0);
      return {
        changes: { ...edit, insert: prefix + content + suffix + tail }, selection: EditorSelection.cursor(head),
        effects: continueMark.of(tail && suffix ? { closeFrom: edit.from + prefix.length + content.length, close: suffix, at: head } : null),
        userEvent: 'input.type', scrollIntoView: true,
      };
    }
  }
  if (typing && state.selection.ranges.length === 1 && state.selection.main.empty) {
    const head = state.selection.main.head;
    let end = head;
    let close = '';
    for (const span of spansAt(state, head).reverse()) {
      if (span.end !== end || !CONTINUED_MARKS.has(span.name)) continue;
      close += span.close;
      end = span.to;
    }
    if (close) {
      let inserted: string | null = null;
      tr.changes.iterChanges((from, to, _a, _b, text) => { if (from === head && to === head) inserted = text.toString(); });
      if (inserted !== null && /\s$/.test(inserted) && !/\n/.test(inserted)) {
        const text = String(inserted);
        const content = text.trimEnd();
        const tail = text.slice(content.length);
        const at = end + text.length;
        return {
          changes: { from: head, to: end, insert: content + close + tail }, selection: EditorSelection.cursor(at),
          effects: continueMark.of({ closeFrom: head + content.length, close, at }), userEvent: 'input.type',
        };
      }
    }
  }
  if (!tr.isUserEvent('delete') && !typing && !tr.isUserEvent('input.drop') && !tr.isUserEvent('input.replace')) return tr;
  const extra: { from: number; to: number }[] = [];
  const removed: { from: number; to: number; insert: number }[] = [];
  tr.changes.iterChanges((from, to, _a, _b, text) => { if (to > from) removed.push({ from, to, insert: text.length }); });
  for (const change of removed) {
    for (const span of spansAt(state, change.from, change.to)) {
      const contentGone = change.from <= span.start && change.to >= span.end && change.insert === 0;
      const openingCut = change.from < span.start && change.to > span.from;
      const closingCut = change.from < span.to && change.to > span.end;
      if (contentGone || openingCut || closingCut) {
        extra.push({ from: span.from, to: span.start }, { from: span.end, to: span.to });
      }
    }
  }
  if (!extra.length) return tr;
  const ranges = extra.map((r) => ({ from: tr.changes.mapPos(r.from, 1), to: tr.changes.mapPos(r.to, -1) }))
    .filter((r) => r.to > r.from).sort((a, b) => a.from - b.from);
  const merged: { from: number; to: number }[] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && last.to >= r.from) last.to = Math.max(last.to, r.to);
    else merged.push({ ...r });
  }
  if (!merged.length) return tr;
  const changes = ChangeSet.of(merged, tr.newDoc.length);
  return [tr, { changes, selection: tr.newSelection.map(changes), sequential: true }];
});

interface CreatedAlias { from: number; to: number; target: string }
class AliasOrigin extends RangeValue {
  constructor(readonly target: string) { super(); }
  eq(other: AliasOrigin): boolean { return this.target === other.target; }
}
const rememberAliases = StateEffect.define<CreatedAlias[]>();
export const createdAliases = StateField.define<RangeSet<AliasOrigin>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) if (effect.is(rememberAliases)) next = next.update({ add: effect.value.map((a) => new AliasOrigin(a.target).range(a.from, a.to)), sort: true });
    tr.changes.iterChangedRanges((_a, _b, from, to) => {
      next = next.update({ filterFrom: from, filterTo: to, filter: (start, _end, origin) => tr.newDoc.sliceString(start, start + origin.target.length + 3) === `[[${origin.target}|` });
    });
    return next;
  },
});

/** Editing a target's displayed text preserves the target and creates an alias on first input. */
export const wikilinkAliasInput = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !['input.type', 'input.paste', 'input.drop', 'input.replace', 'delete'].some((event) => tr.isUserEvent(event))) return tr;
  const state = tr.startState;
  const edits: ChangeSpec[] = [];
  let selection = tr.newSelection;
  const seen = new Set<number>();
  const created: CreatedAlias[] = [];
  const restored = new Set<number>();
  tr.changes.iterChangedRanges((start, end) => state.field(createdAliases).between(start, end, (oldFrom, _oldTo, origin) => {
    if (restored.has(oldFrom)) return;
    restored.add(oldFrom);
    const from = tr.changes.mapPos(oldFrom, -1);
    const complete = `[[${origin.target}|${origin.target}]]`;
    if (tr.newDoc.sliceString(from, from + complete.length) === complete) edits.push({ from: from + 2, to: from + origin.target.length + 3 });
  }));
  tr.changes.iterChanges((from, to, _a, _b, inserted) => {
    for (const span of spansAt(state, from, to)) {
      if (span.name !== 'WikiLink' || span.open !== '[[' || from < span.start || to > span.end || seen.has(span.from)) continue;
      if (from === span.start && to === span.end && !inserted.length) continue;
      seen.add(span.from);
      const at = tr.changes.mapPos(span.start, -1);
      const prefix = state.sliceDoc(span.start, span.end) + '|';
      edits.push({ from: at, insert: prefix });
      created.push({ from: tr.changes.mapPos(span.from, -1), to: tr.changes.mapPos(span.to, 1), target: prefix.slice(0, -1) });
    }
  });
  if (!edits.length) return tr;
  const added = ChangeSet.of(edits, tr.newDoc.length);
  selection = selection.map(added, 1);
  return [tr, { changes: added, selection, effects: rememberAliases.of(created.map((a) => ({ ...a, from: added.mapPos(a.from, -1), to: added.mapPos(a.to, 1) }))), sequential: true, annotations: Transaction.userEvent.of(tr.annotation(Transaction.userEvent)!) }];
});
