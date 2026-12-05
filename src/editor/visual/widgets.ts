import { Decoration, WidgetType, type EditorView } from '@codemirror/view';
import type { EditorState, Range } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { syntaxTree } from '@codemirror/language';
import { RenderedBlockWidget } from '../live/rendered';
import { MathWidget } from '../live/widgets';
import { setPopup } from './popover';
import { parseCalloutHeader } from '../syntax/patterns';
import { ctxOf } from '../live/context';

class VisualBlockWidget extends WidgetType {
  private child: WidgetType | null = null;
  constructor(readonly text: string, readonly kind: string, readonly line: number, readonly references: string, readonly detectCodeLanguage: boolean) { super(); }
  eq(other: VisualBlockWidget): boolean { return this.text === other.text && this.kind === other.kind && this.line === other.line && this.references === other.references && this.detectCodeLanguage === other.detectCodeLanguage; }
  get estimatedHeight(): number { return -1; }
  toDOM(view: EditorView): HTMLElement {
    const dom = document.createElement('div');
    dom.className = 've-block';
    this.child = this.kind === 'BlockMath'
      ? new MathWidget(this.text.replace(/^\s*\$\$/, '').replace(/\$\$\s*$/, '').trim(), true)
      : new RenderedBlockWidget(this.text + this.references, this.kind === 'Blockquote' ? 'lp-callout' : this.kind === 'HTMLBlock' ? 'lp-rendered-html' : 'lp-rendered-code', this.line);
    const rendered = this.child.toDOM(view);
    rendered.querySelector('.lp-rendered-edit')?.remove();
    dom.append(rendered);
    const edit = dom.appendChild(document.createElement('button'));
    edit.type = 'button';
    edit.className = 'btn btn-ghost ve-block-edit';
    edit.textContent = this.kind === 'FencedCode' ? 'Edit code' : this.kind === 'BlockMath' ? 'Edit math' : 'Edit as Markdown';
    edit.addEventListener('click', () => {
      const from = view.posAtDOM(dom);
      view.dispatch({ effects: setPopup.of({ kind: 'block', from, to: from + this.text.length, label: edit.textContent! }) });
    });
    dom.addEventListener('mousedown', (event) => {
      if (event.button !== 0 || (event.target as HTMLElement).closest('a, button, input, summary, .md-callout-fold, .md-callout-title, .md-copy-code, iframe, video, audio')) return;
      // Native selection inside a noneditable widget maps back to its opening fence.
      event.preventDefault();
      event.stopPropagation();
      const from = view.posAtDOM(dom);
      const rect = dom.getBoundingClientRect();
      const anchor = event.clientY < rect.top + rect.height / 2 ? from : from + this.text.length;
      view.dispatch({ selection: { anchor } });
      view.focus();
    }, { capture: true });
    return dom;
  }
  destroy(dom: HTMLElement): void { if (this.child) this.child.destroy(dom.firstElementChild as HTMLElement); }
  ignoreEvent(): boolean { return true; }
}

export function visualBlocks(): (state: EditorState, node: SyntaxNode) => Range<Decoration> | null {
  const cache = new WeakMap<object, boolean>();
  const references = new WeakMap<object, Map<string, string>>();
  const normalize = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();
  const definitions = (state: EditorState, source: string): string => {
    const tree = syntaxTree(state);
    let cached = references.get(tree);
    if (!cached) {
      cached = new Map();
      for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
        if (node.name !== 'LinkReference' && node.name !== 'FootnoteDefinition') continue;
        const text = state.sliceDoc(node.from, node.to);
        const label = /^\[([^\]]+)\]:/.exec(text)?.[1];
        if (label && !cached.has(normalize(label))) cached.set(normalize(label), text);
      }
      references.set(tree, cached);
    }
    const needed = new Set<string>();
    for (const match of source.matchAll(/\[([^\]]+)\]/g)) {
      const text = cached.get(normalize(match[1]));
      if (text) needed.add(text);
    }
    return needed.size ? '\n\n' + [...needed].join('\n\n') : '';
  };
  const unsupported = (state: EditorState, node: SyntaxNode): boolean => {
    const tree = node.tree;
    const cached = tree && cache.get(tree);
    if (cached !== null && cached !== undefined) return cached;
    let result = ['FencedCode', 'CodeBlock', 'BlockMath', 'HTMLBlock', 'CommentBlock', 'LinkReference', 'Table'].includes(node.name);
    if (node.name === 'Blockquote') result = !!parseCalloutHeader(state.sliceDoc(node.from, state.doc.lineAt(node.from).to).replace(/^>\s?/, ''));
    if (node.name === 'Image') result = state.doc.lineAt(node.from).number !== state.doc.lineAt(node.to).number || !node.getChild('URL');
    if (node.name === 'InlineMath') result = state.sliceDoc(node.from, node.from + 2) === '$$';
    for (let child = node.firstChild; !result && child; child = child.nextSibling) result = unsupported(state, child);
    if (tree) cache.set(tree, result);
    return result;
  };
  return (state, node) => {
    if (node.name === 'Table' || node.name === 'Frontmatter' || !unsupported(state, node)) return null;
    const from = state.doc.lineAt(node.from).from;
    const to = state.doc.lineAt(node.to).to;
    const text = state.sliceDoc(from, to);
    const refs = ['Paragraph', 'ListItem', 'Blockquote'].includes(node.name) && text.includes('[') ? definitions(state, text) : '';
    return Decoration.replace({ block: true, widget: new VisualBlockWidget(text, node.name, state.doc.lineAt(from).number - 1, refs, ctxOf(state).app?.settings.store.editor.detectCodeLanguage !== false) }).range(from, to);
  };
}
