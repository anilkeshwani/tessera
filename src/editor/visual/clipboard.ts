import { EditorView } from '@codemirror/view';
import { getMarkdownIt } from '../render/markdown';
import { sanitizeToFragment } from '../render/sanitize';
import { ctxOf } from '../live/context';
import { spansAt } from './marks';
import { footnoteNumbers } from '../live/footnoteNumbers';
import { syntaxTree } from '@codemirror/language';

export function selectionFormats(view: EditorView): { markdown: string; html: string; text: string } {
  const state = view.state;
  const markdown = state.selection.ranges.map((range) => {
    let from = range.from;
    let to = range.to;
    const spans = spansAt(state, from, to);
    for (const span of [...spans].reverse()) {
      if (from === span.start && to === span.end) { from = span.from; to = span.to; }
    }
    let text = state.sliceDoc(from, to);
    for (const span of [...spans].reverse()) {
      if (from >= span.start && to <= span.end && from !== to) text = span.open + text + span.close;
    }
    return text;
  }).join('\n');
  const ctx = ctxOf(state);
  const labels = state.field(footnoteNumbers, false)?.byLabel.keys();
  const references: string[] = [];
  for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === 'LinkReference') references.push(state.sliceDoc(node.from, node.to));
  }
  const rendered = getMarkdownIt({ breaks: true }).render(markdown + (references.length ? '\n\n' + references.join('\n') : ''), {
    static: true, sourcePath: ctx.path(), resolveLink: (path: string) => !!ctx.resolve(path),
    footnotes: { defs: new Set(labels), refs: new Map(), list: [] },
  });
  const host = document.createElement('div');
  host.append(sanitizeToFragment(rendered));
  const text = host.textContent ?? '';
  return { markdown, html: host.innerHTML, text: text.replace(/\n$/, '') };
}

export const visualClipboard = EditorView.domEventHandlers({
  copy(event, view) {
    if (!event.clipboardData || view.state.selection.main.empty) return false;
    const data = selectionFormats(view);
    event.clipboardData.setData('text/plain', data.text);
    event.clipboardData.setData('text/markdown', data.markdown);
    event.clipboardData.setData('text/html', data.html);
    event.preventDefault();
    return true;
  },
  cut(event, view) {
    if (!event.clipboardData || view.state.selection.main.empty) return false;
    const data = selectionFormats(view);
    event.clipboardData.setData('text/plain', data.text);
    event.clipboardData.setData('text/markdown', data.markdown);
    event.clipboardData.setData('text/html', data.html);
    event.preventDefault();
    view.dispatch(view.state.replaceSelection(''), { userEvent: 'delete.cut' });
    return true;
  },
});
