import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { StateField, type EditorState, type Range, type Transaction } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import type { SyntaxNode, Tree } from '@lezer/common';
import { ctxOf, refreshLive, touches } from './context';
import { MathWidget } from './widgets';
import { parseCalloutHeader } from '../syntax/patterns';
import { hasCodeBlockProcessor } from '../render/registry';
import { TableWidget } from './table';
import { parseTable } from '../logic/tableModel';
import { RenderedBlockWidget } from './rendered';
import { HeaderWidget } from './header';
import { firstHeadingRepeatsTitle, TITLE_SCAN_CHARS } from '../render/inlineTitle';
import { stem } from '@/core/path';

import { setTableRaw } from './tableState';
export { setTableRaw } from './tableState';

class TableRawButton extends WidgetType {
  toDOM(view: EditorView): HTMLElement {
    const button = document.createElement('button'); button.className = 'lp-table-raw-toggle'; button.textContent = 'Render table';
    button.onclick = () => { const from = view.posAtDOM(button); view.dispatch({ selection: { anchor: from }, effects: setTableRaw.of(from) }); };
    return button;
  }
}

type BlockKind = 'table' | 'math' | 'rendered' | 'frontmatter';

const RENDERED_LANGS = new Set(['mermaid', 'query']);

function fenceLang(state: EditorState, node: SyntaxNode): string {
  const info = node.getChild('CodeInfo');
  return info ? state.sliceDoc(info.from, info.to).trim().split(/\s/)[0].toLowerCase() : '';
}

/** Which block widget replaces a top-level node in the current state, or null when it shows as text. */
export function blockKindOf(state: EditorState, node: SyntaxNode, rawTables: readonly number[] = state.field(blockField, false)?.rawTables ?? []): BlockKind | null {
  if (node.name !== 'Table' && node.parent && node.parent.parent) return null;
  switch (node.name) {
    case 'Frontmatter':
      return node.from === 0 && ctxOf(state).properties() !== 'source' ? 'frontmatter' : null;
    case 'Table': {
      if (ctxOf(state).app?.settings.store.editor.renderTables === false || rawTables.includes(state.doc.lineAt(node.from).from)) return null;
      for (const r of state.selection.ranges) if (r.from < node.to && r.to > node.from && (r.from > node.from || r.to < node.to)) return null;
      return 'table';
    }
    case 'BlockMath':
      return touches(state, node.from, node.to) ? null : 'math';
    case 'FencedCode': {
      const lang = fenceLang(state, node);
      if (!lang || (!RENDERED_LANGS.has(lang) && !hasCodeBlockProcessor(lang))) return null;
      return touches(state, node.from, node.to) ? null : 'rendered';
    }
    case 'Blockquote': {
      const first = state.doc.lineAt(node.from).text.replace(/^\s*>\s?/, '');
      if (!parseCalloutHeader(first) || containsTable(node)) return null;
      return touches(state, node.from, node.to) ? null : 'rendered';
    }
    // Raw HTML renders sanitized, like reading view, until the cursor enters it.
    case 'HTMLBlock':
      return touches(state, node.from, node.to) ? null : 'rendered';
    default:
      return null;
  }
}

/** Used by the inline plugin to skip nodes the block field already replaces. */
export function blockWidgetShown(state: EditorState, node: SyntaxNode): boolean {
  return blockKindOf(state, node) !== null;
}

function widgetFor(state: EditorState, node: SyntaxNode, rawTables: readonly number[], previous?: DecorationSet): Range<Decoration> | null {
  const kind = blockKindOf(state, node, rawTables);
  if (!kind || kind === 'frontmatter') return null;
  const from = state.doc.lineAt(node.from).from;
  const to = state.doc.lineAt(node.to).to;
  const text = state.sliceDoc(from, to);
  switch (kind) {
    case 'table': {
      let old: TableWidget | undefined;
      previous?.between(from, from, (start, _end, value) => {
        if (start === from && value.spec.widget instanceof TableWidget) old = value.spec.widget;
      });
      if (old?.text === text) return Decoration.replace({ widget: old, block: true }).range(from, to);
      const doc = state.doc, first = doc.lineAt(from).number;
      const prefix = (row: SyntaxNode) => doc.sliceString(doc.lineAt(row.from).from, row.from);
      const headerText = doc.sliceString(from, doc.line(first + 1).to);
      if (!old || old.text.slice(0, headerText.length + 1) !== headerText + (text[headerText.length] ?? '')) {
        const header = node.getChild('TableHeader'), delimiter = node.getChild('TableDelimiter');
        if (!header || !delimiter || !parseTable(headerText, [prefix(header), prefix(delimiter)])) return null;
      }
      return Decoration.replace({ widget: new TableWidget(text, () => {
        const prefixes: string[] = [];
        for (let row = node.firstChild; row; row = row.nextSibling) {
          if (row.name === 'TableHeader' || row.name === 'TableRow' || row.name === 'TableDelimiter') {
            prefixes[doc.lineAt(row.from).number - first] = prefix(row);
          }
        }
        return parseTable(text, prefixes);
      }), block: true }).range(from, to);
    }
    case 'math': {
      const tex = text.trim().replace(/^\$\$/, '').replace(/\$\$$/, '').trim();
      return Decoration.replace({ widget: new MathWidget(tex, true), block: true }).range(from, to);
    }
    case 'rendered': {
      const lineOffset = state.doc.lineAt(from).number - 1;
      const cls = node.name === 'Blockquote' ? 'lp-callout' : node.name === 'HTMLBlock' ? 'lp-rendered-html' : `lp-rendered-code lp-rendered-${fenceLang(state, node)}`;
      return Decoration.replace({ widget: new RenderedBlockWidget(text, cls, lineOffset, ctxOf(state).app?.settings.store.editor.detectCodeLanguage !== false), block: true }).range(from, to);
    }
  }
}

function widgetsFor(state: EditorState, node: SyntaxNode, rawTables: readonly number[], previous?: DecorationSet): Range<Decoration>[] {
  if (node.name === 'Paragraph') return paragraphMath(state, node);
  if (node.name === 'Table' && rawTables.includes(state.doc.lineAt(node.from).from)) return [Decoration.widget({ widget: new TableRawButton(), block: true, side: -1 }).range(state.doc.lineAt(node.from).from)];
  const d = widgetFor(state, node, rawTables, previous);
  if (d) return [d];
  const children: Range<Decoration>[] = [];
  if (node.name === 'Blockquote' || node.name === 'BulletList' || node.name === 'OrderedList' || node.name === 'ListItem') for (let c = node.firstChild; c; c = c.nextSibling) children.push(...widgetsFor(state, c, rawTables, previous));
  return children;
}

function containsTable(node: SyntaxNode): boolean {
  if (node.name === 'Table') return true;
  for (let c = node.firstChild; c; c = c.nextSibling) if (containsTable(c)) return true;
  return false;
}

/** `$$...$$` that fills whole lines inside a paragraph (no blank lines around it) renders as display math. */
function paragraphMath(state: EditorState, node: SyntaxNode): Range<Decoration>[] {
  const out: Range<Decoration>[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.name !== 'InlineMath' || state.sliceDoc(c.from, c.from + 2) !== '$$') continue;
    const first = state.doc.lineAt(c.from);
    const last = state.doc.lineAt(c.to);
    if (state.sliceDoc(first.from, c.from).trim() || state.sliceDoc(c.to, last.to).trim()) continue;
    if (touches(state, first.from, last.to)) continue;
    const tex = state.sliceDoc(c.from + 2, c.to - 2).trim();
    out.push(Decoration.replace({ widget: new MathWidget(tex, true), block: true }).range(first.from, last.to));
  }
  return out;
}

/** The inline title and the properties widget at the top of the note. */
function headerDecoration(state: EditorState): Range<Decoration> | null {
  const ctx = ctxOf(state);
  const tree = syntaxTree(state);
  const first = tree.topNode.firstChild;
  const fm = first && first.name === 'Frontmatter' && first.from === 0 ? first : null;
  const mode = ctx.properties();
  const showTitle = ctx.showInlineTitle() && !firstHeadingRepeatsTitle(state.doc.sliceString(0, TITLE_SCAN_CHARS), ctx.app?.titles?.get()?.displayTitle(ctx.path()) ?? stem(ctx.path()));
  if (fm && mode !== 'source') {
    // The YAML child is a mounted tree, so derive its range from the fence lines.
    const contentFrom = Math.min(state.doc.lineAt(0).to + 1, fm.to);
    const lastLine = state.doc.lineAt(fm.to);
    const closed = lastLine.number > 1 && /^(---|\.\.\.)\s*$/.test(lastLine.text);
    const contentTo = closed ? Math.max(contentFrom, lastLine.from - 1) : fm.to;
    const yamlText = state.sliceDoc(contentFrom, contentTo);
    const widget = new HeaderWidget(showTitle, mode === 'visible' || mode === 'collapsed', yamlText);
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
  rawTables: number[];
}

function topLevelSpan(tree: Tree, from: number, to: number): { from: number; to: number; nodes: SyntaxNode[] } {
  const top = tree.topNode;
  let node: SyntaxNode | null = top.childBefore(from) ?? top.firstChild;
  const nodes: SyntaxNode[] = [];
  let a = from;
  let b = to;
  for (; node && node.from <= to; node = node.nextSibling) {
    if (node.to < from) continue;
    nodes.push(node);
    a = Math.min(a, node.from);
    b = Math.max(b, node.to);
  }
  return { from: a, to: b, nodes };
}

function buildRange(state: EditorState, tree: Tree, from: number, to: number, rawTables: readonly number[], previous: DecorationSet): { from: number; to: number; decos: Range<Decoration>[] } {
  const span = topLevelSpan(tree, from, to);
  const decos: Range<Decoration>[] = [];
  for (const n of span.nodes) {
    if (n.name === 'Frontmatter') continue;
    decos.push(...widgetsFor(state, n, rawTables, previous));
  }
  return { from: state.doc.lineAt(span.from).from, to: state.doc.lineAt(Math.min(span.to, state.doc.length)).to, decos };
}

/** Full build, used on creation and configuration changes. */
export function buildBlocks(state: EditorState, rawTables: readonly number[] = []): Range<Decoration>[] {
  const tree = syntaxTree(state);
  const out: Range<Decoration>[] = [];
  const header = headerDecoration(state);
  if (header) out.push(header);
  for (let n = tree.topNode.firstChild; n; n = n.nextSibling) {
    if (n.name === 'Frontmatter') continue;
    out.push(...widgetsFor(state, n, rawTables));
  }
  return out;
}

function full(state: EditorState, rawTables: number[]): BlockFieldValue {
  const tree = syntaxTree(state);
  return { decos: Decoration.set(buildBlocks(state, rawTables), true), parsedTo: tree.length, tree, rawTables };
}

/**
 * Block widgets (tables, callouts, display math, diagrams, properties). Updated incrementally:
 * edits rebuild only the top-level blocks they touch, selection moves only the blocks the old and
 * new selection touch, and background parsing only the newly parsed tail.
 */
export const blockField = StateField.define<BlockFieldValue>({
  create: (state) => full(state, []),
  update(value, tr: Transaction) {
    const state = tr.state;
    let rawTables = value.rawTables;
    let forceFull = tr.effects.some((e) => e.is(refreshLive)) || tr.reconfigured;
    for (const e of tr.effects) {
      if (e.is(setTableRaw)) {
        rawTables = rawTables.includes(e.value) ? rawTables.filter(p => p !== e.value) : [...rawTables, e.value];
        forceFull = true;
      }
    }
    if (tr.docChanged) rawTables = rawTables.map((p) => tr.changes.mapPos(p));
    if (forceFull) return full(state, rawTables);

    const tree = syntaxTree(state);
    const ranges: [number, number][] = [];
    let decos = value.decos;
    if (tr.docChanged) {
      decos = decos.map(tr.changes);
      tr.changes.iterChangedRanges((_fa, _ta, fb, tb) => ranges.push([fb, tb]));
    }
    if (tr.selection || tr.docChanged) {
      for (const r of tr.startState.selection.ranges) {
        const a = tr.changes.mapPos(r.from, -1);
        const b = tr.changes.mapPos(r.to, 1);
        ranges.push([a, b]);
      }
      for (const r of state.selection.ranges) ranges.push([r.from, r.to]);
    }
    if (tree !== value.tree && !tr.docChanged) ranges.push([Math.max(0, Math.min(value.parsedTo, tree.length) - 1), tree.length]);
    if (!ranges.length) return { ...value, tree, rawTables };

    const headerTouched = ranges.some(([a]) => a <= (tree.topNode.firstChild?.name === 'Frontmatter' ? tree.topNode.firstChild.to : 0));
    for (const [a, b] of ranges) {
      const r = buildRange(state, tree, a, b, rawTables, decos);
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
    return { decos, parsedTo: tree.length, tree, rawTables };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.decos),
});
