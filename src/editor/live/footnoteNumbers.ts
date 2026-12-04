import { StateField, type EditorState, type Transaction } from '@codemirror/state';
import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from '@codemirror/language';

type Kind = 'ref' | 'inline' | 'def';
interface Item {
  pos: number;
  kind: Kind;
  label: string;
}

export interface FootnoteNumbers {
  /** References, inline footnotes and definitions in document order; the cache numbers are derived from. */
  items: readonly Item[];
  /** Number of each defined label, in order of its first reference, as reading view numbers them. */
  byLabel: ReadonlyMap<string, number>;
  /** Number of each inline footnote `^[...]`, keyed by its offset. */
  byPos: ReadonlyMap<number, number>;
  /** False while the syntax tree covers less than the document. */
  complete: boolean;
}

const NAMES: Record<string, Kind> = { FootnoteRef: 'ref', InlineFootnote: 'inline', FootnoteDefinition: 'def' };

/** Footnote nodes that start inside `[from, to]`. Code never yields them, so references in code stay uncounted. */
function scan(state: EditorState, from: number, to: number): Item[] {
  const out: Item[] = [];
  syntaxTree(state).iterate({
    from,
    to,
    enter: (ref) => {
      const kind = NAMES[ref.name];
      if (!kind) return;
      if (ref.from >= from && ref.from <= to) {
        const label = kind === 'inline' ? null : ref.node.getChild('FootnoteLabel');
        out.push({ pos: ref.from, kind, label: label ? state.doc.sliceString(label.from, label.to) : '' });
      }
      return false;
    },
  });
  return out;
}

function number(items: readonly Item[], complete: boolean): FootnoteNumbers {
  const defined = new Set<string>();
  for (const it of items) if (it.kind === 'def') defined.add(it.label);
  const byLabel = new Map<string, number>();
  const byPos = new Map<number, number>();
  let n = 0;
  for (const it of items) {
    if (it.kind === 'inline') byPos.set(it.pos, ++n);
    else if (it.kind === 'ref' && defined.has(it.label) && !byLabel.has(it.label)) byLabel.set(it.label, ++n);
  }
  return { items, byLabel, byPos, complete };
}

function full(state: EditorState): FootnoteNumbers {
  const len = state.doc.length;
  return number(scan(state, 0, len), syntaxTreeAvailable(state, len));
}

/** Backticks and tildes open or close code, which changes whether later references count. */
function touchesCode(tr: Transaction): boolean {
  let hit = false;
  tr.changes.iterChanges((fa, ta, _fb, _tb, inserted) => {
    if (hit) return;
    hit = /[`~]/.test(inserted.toString()) || /[`~]/.test(tr.startState.doc.sliceString(fa, ta));
  });
  return hit;
}

/**
 * Footnote numbers for live preview, in order of first reference like reading view. The cache is
 * updated from the changed lines only, so typing does not walk the whole document. A change that
 * touches code markers, or a syntax tree that was still incomplete, rescans the document.
 */
export const footnoteNumbers = StateField.define<FootnoteNumbers>({
  create(state) {
    ensureSyntaxTree(state, state.doc.length, 50);
    return full(state);
  },
  update(value, tr) {
    const treeChanged = syntaxTree(tr.startState) !== syntaxTree(tr.state);
    if (!tr.docChanged) return treeChanged && !value.complete ? full(tr.state) : value;
    if (!value.complete || touchesCode(tr)) return full(tr.state);
    const doc = tr.newDoc;
    const regions: [number, number][] = [];
    tr.changes.iterChangedRanges((_fa, _ta, fb, tb) => {
      const a = doc.lineAt(fb).from;
      const b = doc.lineAt(tb).to;
      const last = regions[regions.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b);
      else regions.push([a, b]);
    });
    const inRegion = (pos: number) => regions.some(([a, b]) => pos >= a && pos <= b);
    const items: Item[] = [];
    for (const it of value.items) {
      const pos = tr.changes.mapPos(it.pos, 1);
      if (!inRegion(pos)) items.push({ ...it, pos });
    }
    for (const [a, b] of regions) items.push(...scan(tr.state, a, b));
    items.sort((x, y) => x.pos - y.pos);
    return number(items, syntaxTreeAvailable(tr.state, doc.length));
  },
});
