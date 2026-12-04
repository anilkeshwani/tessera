import { RangeSet, RangeValue, StateField, type EditorState, type Range, type Text, type Transaction } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { Tree } from '@lezer/common';

type Kind = 'ref' | 'inline' | 'def';
interface Item {
  pos: number;
  end: number;
  kind: Kind;
  label: string;
}

class Note extends RangeValue {
  constructor(readonly kind: Kind, readonly label: string, readonly number = 0) { super(); }
  startSide = 1;
  endSide = -1;
}

class PositionNumbers implements ReadonlyMap<number, number> {
  constructor(private readonly ranges: RangeSet<Note>) {}
  get size(): number { return this.ranges.size; }
  get(pos: number): number | undefined {
    let number: number | undefined;
    this.ranges.between(pos, pos, (from, _to, value) => { if (from === pos) number = value.number; });
    return number;
  }
  has(pos: number): boolean { return this.get(pos) !== undefined; }
  *entries(): MapIterator<[number, number]> {
    for (const cur = this.ranges.iter(); cur.value; cur.next()) yield [cur.from, cur.value.number];
  }
  *keys(): MapIterator<number> { for (const [pos] of this) yield pos; }
  *values(): MapIterator<number> { for (const [, number] of this) yield number; }
  [Symbol.iterator](): MapIterator<[number, number]> { return this.entries(); }
  forEach(fn: (value: number, key: number, map: ReadonlyMap<number, number>) => void, thisArg?: unknown): void {
    for (const [pos, number] of this) fn.call(thisArg, number, pos, this);
  }
}

export interface FootnoteNumbers {
  readonly items: readonly Item[];
  readonly byLabel: ReadonlyMap<string, number>;
  readonly byPos: ReadonlyMap<number, number>;
  readonly complete: boolean;
}

class Numbers implements FootnoteNumbers {
  readonly byPos: ReadonlyMap<number, number>;
  constructor(
    readonly ranges: RangeSet<Note>, readonly inline: RangeSet<Note>,
    readonly byLabel: ReadonlyMap<string, number>, readonly complete: boolean, readonly carets: number,
    readonly parsedTo: number,
  ) { this.byPos = new PositionNumbers(inline); }
  get items(): readonly Item[] {
    const items: Item[] = [];
    for (const cur = this.ranges.iter(); cur.value; cur.next()) {
      items.push({ pos: cur.from, end: cur.to, kind: cur.value.kind, label: cur.value.label });
    }
    return items;
  }
}

const NAMES: Record<string, Kind> = { FootnoteRef: 'ref', InlineFootnote: 'inline', FootnoteDefinition: 'def' };

function scan(state: EditorState, from: number, to: number, tree = syntaxTree(state)): Range<Note>[] {
  const out: Range<Note>[] = [];
  tree.iterate({ from, to, enter: (ref) => {
    let kind = NAMES[ref.name];
    if (!kind) return;
    if (kind === 'ref' && state.doc.sliceString(ref.to, ref.to + 1) === ':') {
      const line = state.doc.lineAt(ref.from);
      // Reading view lets a definition interrupt a paragraph without a blank line.
      if (/^ {0,3}$/.test(state.doc.sliceString(line.from, ref.from))) kind = 'def';
    }
    const label = kind === 'inline' ? null : ref.node.getChild('FootnoteLabel');
    out.push(new Note(kind, label ? state.doc.sliceString(label.from, label.to) : '').range(ref.from, ref.to));
    // Definition bodies take part in reading view's first-reference order.
    if (kind !== 'def') return false;
  } });
  return out;
}

function number(ranges: RangeSet<Note>, complete: boolean, carets: number, parsedTo: number): Numbers {
  const defined = new Set<string>();
  for (const cur = ranges.iter(); cur.value; cur.next()) if (cur.value.kind === 'def') defined.add(cur.value.label);
  const byLabel = new Map<string, number>();
  const inline: Range<Note>[] = [];
  let n = 0;
  for (const cur = ranges.iter(); cur.value; cur.next()) {
    const it = cur.value;
    if (it.kind === 'inline') inline.push(new Note('inline', '', ++n).range(cur.from, cur.to));
    else if (it.kind === 'ref' && defined.has(it.label) && !byLabel.has(it.label)) byLabel.set(it.label, ++n);
  }
  return new Numbers(ranges, RangeSet.of(inline, true), byLabel, complete, carets, parsedTo);
}

function countCarets(doc: Text, from = 0, to = doc.length): number {
  let count = 0;
  for (const chunk of doc.iterRange(from, to)) for (let i = 0; i < chunk.length; i++) if (chunk.charCodeAt(i) === 94) count++;
  return count;
}

function full(state: EditorState, carets: number, tree: Tree = syntaxTree(state)): Numbers {
  return number(carets ? RangeSet.of(scan(state, 0, state.doc.length, tree), true) : RangeSet.empty, tree.length >= state.doc.length, carets, tree.length);
}

function blockRange(state: EditorState, from: number, to: number): [number, number] {
  const tree = syntaxTree(state);
  for (const pos of [from, to]) {
    for (const side of [-1, 1] as const) {
      let node = tree.resolveInner(pos, side);
      while (node.parent && node.parent.parent) node = node.parent;
      if (node.parent) { from = Math.min(from, node.from); to = Math.max(to, node.to); }
    }
  }
  return [from, to];
}

function plainTextEdit(tr: Transaction, from: number, to: number, inserted: Text): boolean {
  if (/[^\p{L}\p{N} ]/u.test(tr.startState.doc.sliceString(from, to) + inserted.toString())) return false;
  if (!/^[\p{L}\p{N}]{2}$/u.test(tr.startState.doc.sliceString(Math.max(0, from - 1), from) + tr.startState.doc.sliceString(to, to + 1))) return false;
  for (const pos of [from, to]) {
    let node = syntaxTree(tr.startState).resolveInner(pos);
    while (node.parent && !node.type.isTop) {
      if (node.name === 'FootnoteLabel' || node.name === 'FootnoteRef') return false;
      if (node.name === 'Paragraph' || node.name === 'FootnoteDefinition' || node.name === 'InlineFootnote') break;
      node = node.parent;
    }
    if (node.type.isTop) return false;
  }
  return true;
}

function touchesFence(tr: Transaction): boolean {
  const hasFence = (doc: Text, from: number, to: number) => {
    for (const line of doc.iterRange(doc.lineAt(from).from, doc.lineAt(to).to)) {
      if (/`{3}|~{3}/.test(line)) return true;
    }
    return false;
  };
  let found = false;
  tr.changes.iterChangedRanges((fa, ta, fb, tb) => {
    found ||= hasFence(tr.startState.doc, fa, ta) || hasFence(tr.newDoc, fb, tb);
  });
  return found;
}

function regions(tr: Transaction, ranges: RangeSet<Note>): [number, number][] {
  const out: [number, number][] = [];
  tr.changes.iterChanges((fa, ta, fb, tb, inserted) => {
    if (plainTextEdit(tr, fa, ta, inserted)) return;
    let from = tr.newDoc.lineAt(fb).from, to = tr.newDoc.lineAt(tb).to;
    const oldText = tr.startState.doc.sliceString(fa, ta);
    // Delimiters and line breaks can change the containing block.
    if (/[^\p{L}\p{N}]/u.test(oldText + inserted.toString()) || !tr.startState.doc.lineAt(fa).text.trim()) {
      const [a, b] = blockRange(tr.startState, fa, ta);
      from = Math.min(from, tr.changes.mapPos(a, -1));
      to = Math.max(to, tr.changes.mapPos(b, 1));
      [from, to] = blockRange(tr.state, from, to);
    }
    ranges.between(from, to, (a, b) => { from = Math.min(from, a); to = Math.max(to, b); });
    // A multiline node may start on an unchanged line.
    for (const pos of [from, to]) {
      for (let node = syntaxTree(tr.state).resolveInner(pos); node.parent; node = node.parent) {
        if (NAMES[node.name]) { from = Math.min(from, node.from); to = Math.max(to, node.to); }
      }
    }
    const last = out[out.length - 1];
    if (last && from <= last[1]) { last[0] = Math.min(last[0], from); last[1] = Math.max(last[1], to); }
    else out.push([from, to]);
  });
  return out;
}

/** Mapped ranges preserve numbering until an edit changes footnote syntax or definition labels. */
export const footnoteNumbers = StateField.define<Numbers>({
  create(state) {
    const carets = countCarets(state.doc);
    const tree = carets ? ensureSyntaxTree(state, state.doc.length, 50) : null;
    return full(state, carets, tree ?? syntaxTree(state));
  },
  update(value, tr) {
    const treeChanged = syntaxTree(tr.startState) !== syntaxTree(tr.state);
    if (!tr.docChanged) return treeChanged && !value.complete ? full(tr.state, value.carets) : value;
    let carets = value.carets;
    tr.changes.iterChanges((fa, ta, _fb, _tb, inserted) => {
      carets += countCarets(inserted) - countCarets(tr.startState.doc, fa, ta);
    });
    // Counting raw carets also covers footnotes hidden inside code that an edit could expose.
    if (!carets) return new Numbers(RangeSet.empty, RangeSet.empty, new Map(), true, 0, tr.newDoc.length);
    // A fence can change every later block, even when the edited block ends nearby.
    if (touchesFence(tr)) return full(tr.state, carets, ensureSyntaxTree(tr.state, tr.newDoc.length, Infinity) ?? syntaxTree(tr.state));
    let ranges = value.ranges.map(tr.changes);
    let changed = false;
    tr.changes.iterChangedRanges((fa, ta) => {
      value.ranges.between(fa, ta, (a, b) => {
        if (tr.changes.mapPos(a, 1) >= tr.changes.mapPos(b, -1)) changed = true;
      });
    });
    const affected = regions(tr, ranges);
    const parsedTo = syntaxTree(tr.state).length;
    const previousEnd = tr.changes.mapPos(value.parsedTo);
    if (!value.complete && parsedTo > previousEnd) affected.push(blockRange(tr.state, previousEnd, parsedTo));
    for (const [from, to] of affected) {
      const added = scan(tr.state, from, to);
      const previous: Range<Note>[] = [];
      ranges.between(from, to, (a, b, v) => { previous.push(v.range(a, b)); });
      previous.sort((a, b) => a.from - b.from || b.to - a.to);
      added.sort((a, b) => a.from - b.from || b.to - a.to);
      const same = previous.length === added.length && previous.every((r, i) => {
        const next = added[i];
        return r.from === next.from && r.to === next.to && r.value.kind === next.value.kind && r.value.label === next.value.label;
      });
      if (same) continue;
      changed = true;
      ranges = ranges.update({ filterFrom: from, filterTo: to, filter: (a, b) => b < from || a > to, add: added, sort: true });
    }
    const complete = parsedTo >= tr.newDoc.length;
    return changed ? number(ranges, complete, carets, parsedTo)
      : new Numbers(ranges, value.inline.map(tr.changes), value.byLabel, complete, carets, parsedTo);
  },
});
