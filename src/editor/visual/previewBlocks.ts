import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { StateField, type EditorState, type Range, type Transaction } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode, Tree } from '@lezer/common';
import { ctxOf, refreshLive, visualBehavior } from '../live/context';
import { parseCalloutHeader } from '../syntax/patterns';
import { TableWidget } from '../live/table';
import { HeaderWidget } from '../live/header';
import { firstHeadingRepeatsTitle, TITLE_SCAN_CHARS } from '../render/inlineTitle';
import { stem } from '@/core/path';

export function blockWidgetShown(state: EditorState, node: SyntaxNode): boolean {
  if (node.parent && node.parent.parent) return false;
  if (node.name === 'Blockquote') return !!parseCalloutHeader(state.doc.lineAt(node.from).text.replace(/^\s*>\s?/, ''));
  return ['Frontmatter', 'Table', 'BlockMath', 'FencedCode', 'HTMLBlock', 'CommentBlock', 'LinkReference'].includes(node.name);
}

function widgetsFor(state: EditorState, node: SyntaxNode): Range<Decoration>[] {
  if (node.name === 'BulletList' || node.name === 'OrderedList') {
    const out: Range<Decoration>[] = [];
    for (let item = node.firstChild; item; item = item.nextSibling) out.push(...widgetsFor(state, item));
    return out;
  }
  const visual = state.facet(visualBehavior)?.block(state, node);
  if (visual) return [visual];
  if (node.name !== 'Table' || node.parent?.parent) return [];
  const from = state.doc.lineAt(node.from).from;
  const to = state.doc.lineAt(node.to).to;
  return [Decoration.replace({ widget: new TableWidget(state.sliceDoc(from, to)), block: true }).range(from, to)];
}

/** The inline title and the properties widget at the top of the note. */
function headerDecoration(state: EditorState): Range<Decoration> | null {
  const ctx = ctxOf(state);
  const tree = syntaxTree(state);
  const first = tree.topNode.firstChild;
  const fm = first && first.name === 'Frontmatter' && first.from === 0 ? first : null;
  const mode = ctx.properties() === 'source' ? 'visible' : ctx.properties();
  const showTitle = ctx.showInlineTitle() && !firstHeadingRepeatsTitle(state.doc.sliceString(0, TITLE_SCAN_CHARS), stem(ctx.path()));
  if (fm && mode !== 'source') {
    // The YAML child is a mounted tree, so derive its range from the fence lines.
    const contentFrom = Math.min(state.doc.lineAt(0).to + 1, fm.to);
    const lastLine = state.doc.lineAt(fm.to);
    const closed = lastLine.number > 1 && /^(---|\.\.\.)\s*$/.test(lastLine.text);
    const contentTo = closed ? Math.max(contentFrom, lastLine.from - 1) : fm.to;
    const yamlText = state.sliceDoc(contentFrom, contentTo);
    const widget = new HeaderWidget(showTitle, mode === 'visible', yamlText);
    return Decoration.replace({ widget, block: true }).range(0, fm.to);
  }
  if (!showTitle) return null;
  return Decoration.widget({ widget: new HeaderWidget(true, false, null), block: true, side: -1 }).range(0);
}

interface BlockFieldValue {
  decos: DecorationSet;
  /** Parsed extent of the syntax tree when `decos` was computed. */
  parsedTo: number;
  tree: Tree;
}

function topLevelSpan(tree: Tree, from: number, to: number): { from: number; to: number; nodes: SyntaxNode[] } {
  const nodes: SyntaxNode[] = [];
  let a = from;
  let b = to;
  const collect = (parent: SyntaxNode) => {
    for (let node = parent.childBefore(from) ?? parent.firstChild; node && node.from <= to; node = node.nextSibling) {
      if (node.to < from) continue;
      if (node.name === 'BulletList' || node.name === 'OrderedList') collect(node);
      else {
        nodes.push(node);
        a = Math.min(a, node.from);
        b = Math.max(b, node.to);
      }
    }
  };
  collect(tree.topNode);
  return { from: a, to: b, nodes };
}

function buildRange(state: EditorState, tree: Tree, from: number, to: number): { from: number; to: number; decos: Range<Decoration>[] } {
  const span = topLevelSpan(tree, from, to);
  const decos: Range<Decoration>[] = [];
  for (const n of span.nodes) {
    if (n.name === 'Frontmatter') continue;
    decos.push(...widgetsFor(state, n));
  }
  return { from: state.doc.lineAt(span.from).from, to: state.doc.lineAt(Math.min(span.to, state.doc.length)).to, decos };
}

/** Full build, used on creation and configuration changes. */
export function buildBlocks(state: EditorState): Range<Decoration>[] {
  const tree = syntaxTree(state);
  const out: Range<Decoration>[] = [];
  const header = headerDecoration(state);
  if (header) out.push(header);
  for (let n = tree.topNode.firstChild; n; n = n.nextSibling) {
    if (n.name === 'Frontmatter') continue;
    out.push(...widgetsFor(state, n));
  }
  return out;
}

function full(state: EditorState): BlockFieldValue {
  const tree = syntaxTree(state);
  return { decos: Decoration.set(buildBlocks(state), true), parsedTo: tree.length, tree };
}

function referenceIn(tree: Tree, from: number, to: number): boolean {
  for (let node = tree.topNode.childBefore(from) ?? tree.topNode.firstChild; node && node.from <= to; node = node.nextSibling) {
    if (node.to >= from && node.name === 'LinkReference') return true;
  }
  return false;
}

/** Edits rebuild touched blocks; background parsing decorates only the newly parsed tail. */
export const blockField = StateField.define<BlockFieldValue>({
  create: (state) => full(state),
  update(value, tr: Transaction) {
    const state = tr.state;
    if (tr.effects.some((e) => e.is(refreshLive)) || tr.reconfigured) return full(state);

    const tree = syntaxTree(state);
    if (tree !== value.tree) {
      let referencesChanged = !tr.docChanged && referenceIn(tree, value.parsedTo, tree.length);
      tr.changes.iterChangedRanges((fa, ta, fb, tb) => {
        referencesChanged ||= referenceIn(value.tree, fa, ta) || referenceIn(tree, fb, tb);
      });
      if (referencesChanged) return full(state);
    }
    const ranges: [number, number][] = [];
    let decos = value.decos;
    if (tr.docChanged) {
      decos = decos.map(tr.changes);
      tr.changes.iterChangedRanges((_fa, _ta, fb, tb) => ranges.push([fb, tb]));
    }
    if (tree !== value.tree && !tr.docChanged) ranges.push([Math.max(0, Math.min(value.parsedTo, tree.length) - 1), tree.length]);
    if (!ranges.length) return { ...value, tree };

    const headerTouched = ranges.some(([a]) => a <= (tree.topNode.firstChild?.name === 'Frontmatter' ? tree.topNode.firstChild.to : 0));
    for (const [a, b] of ranges) {
      const r = buildRange(state, tree, a, b);
      decos = decos.update({
        filter: (f, _t, d) => (d.spec.widget instanceof HeaderWidget ? true : f < r.from || f > r.to),
        filterFrom: r.from,
        filterTo: r.to,
        add: r.decos,
        sort: true,
      });
    }
    if (headerTouched || tr.docChanged || tree !== value.tree) {
      const header = headerDecoration(state);
      decos = decos.update({ filter: (_f, _t, d) => !(d.spec.widget instanceof HeaderWidget), filterFrom: 0, filterTo: 0 });
      if (header) decos = decos.update({ add: [header], sort: true });
    }
    return { decos, parsedTo: tree.length, tree };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
});
