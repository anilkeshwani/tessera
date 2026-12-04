import { WidgetType, type EditorView } from '@codemirror/view';
import { renderMarkdown } from '../render/render';
import { lucideIcon } from '../render/icons';
import type { RenderHandle } from '../render/types';
import { ctxOf } from './context';

/**
 * A block (callout, mermaid or query fence, registered code block) rendered with the reading-view
 * renderer. Clicking non-interactive content moves the cursor into the source, which reveals it.
 */
export class RenderedBlockWidget extends WidgetType {
  private handle: RenderHandle | null = null;

  constructor(readonly text: string, readonly className: string, readonly lineOffset: number, readonly detectCodeLanguage = true) {
    super();
  }

  eq(other: RenderedBlockWidget): boolean {
    return other.text === this.text && other.className === this.className && other.detectCodeLanguage === this.detectCodeLanguage;
  }

  get estimatedHeight(): number {
    return Math.max(40, this.text.split('\n').length * 26);
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = `lp-rendered ${this.className}`;
    const body = wrap.appendChild(document.createElement('div'));
    body.className = 'lp-rendered-body';
    const ctx = ctxOf(view.state);
    if (ctx.app) {
      this.handle = renderMarkdown(ctx.app, this.text, ctx.path(), body, {
        sync: true,
        depth: 1,
        lineOffset: this.lineOffset,
        scrollRoot: view.scrollDOM,
        visibleCodeOnly: true,
        onTaskToggle: (line, next) => {
          if (line + 1 > view.state.doc.lines) return;
          const l = view.state.doc.line(line + 1);
          const m = /\[(.)\]/.exec(l.text);
          if (m) view.dispatch({ changes: { from: l.from + m.index + 1, to: l.from + m.index + 2, insert: next }, userEvent: 'input.toggle' });
        },
      });
      void this.handle.done.then(() => view.requestMeasure());
    } else {
      body.textContent = this.text;
    }
    const edit = wrap.appendChild(document.createElement('button'));
    edit.type = 'button';
    edit.className = 'lp-rendered-edit';
    edit.title = 'Edit source';
    edit.setAttribute('aria-label', 'Edit source');
    edit.appendChild(lucideIcon('code', 14));
    const reveal = (e: Event) => {
      e.preventDefault();
      const pos = view.posAtDOM(wrap);
      const line = view.state.doc.lineAt(pos);
      view.dispatch({ selection: { anchor: line.to }, scrollIntoView: false });
      view.focus();
    };
    edit.addEventListener('mousedown', reveal);
    wrap.addEventListener('mousedown', (e) => {
      const t = e.target as HTMLElement;
      if (e.button !== 0 || t.closest('a, button, input, summary, .md-callout-fold, .md-callout-title, .md-copy-code, iframe, video, audio')) return;
      if (window.getSelection()?.toString()) return;
      reveal(e);
    });
    return wrap;
  }

  destroy(): void {
    this.handle?.dispose();
    this.handle = null;
  }

  ignoreEvent(): boolean {
    return true;
  }
}
