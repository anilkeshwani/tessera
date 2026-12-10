import { StateField, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, type DecorationSet } from '@codemirror/view';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { lazyComponent } from '@/ui/lazyComponent';
import { loadPanes } from '../deps';
import { ctxOf, refreshLive } from './context';

/** The backlinks pane's in-document list, loaded on first use. */
export const LazyBacklinksInDocument = lazyComponent(() => loadPanes().then((m) => ({ default: m.BacklinksInDocument })));

/** Mounts the backlinks list for `path` into `el`. Returns dispose. */
export function mountBacklinksInDocument(el: HTMLElement, app: App, path: string): () => void {
  return render(() => createComponent(LazyBacklinksInDocument, { app, path }), el);
}

class BacklinksWidget extends WidgetType {
  private dispose: (() => void) | null = null;
  constructor(readonly path: string) {
    super();
  }
  eq(other: BacklinksWidget): boolean {
    return other.path === this.path;
  }
  get estimatedHeight(): number {
    return 120;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = 'lp-backlinks md-backlinks-in-doc';
    const app = ctxOf(view.state).app;
    if (app) this.dispose = mountBacklinksInDocument(el, app, this.path);
    return el;
  }
  destroy(): void {
    this.dispose?.();
    this.dispose = null;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

function build(state: EditorState): DecorationSet {
  const ctx = ctxOf(state);
  if (!ctx.app || !ctx.backlinksInDocument?.()) return Decoration.none;
  const widget = new BacklinksWidget(ctx.path());
  return Decoration.set([Decoration.widget({ widget, block: true, side: 1 }).range(state.doc.length)]);
}

/** "Backlinks in document" under the note in live preview, when the setting is on. */
export const backlinksFooter: Extension = StateField.define<DecorationSet>({
  create: build,
  update(value, tr) {
    if (tr.docChanged || tr.effects.some((e) => e.is(refreshLive))) return build(tr.state);
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});
