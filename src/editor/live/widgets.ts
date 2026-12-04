import { WidgetType, type EditorView } from '@codemirror/view';
import { renderMath } from '../render/math';
import { renderMermaid } from '../render/mermaid';
import { renderEmbed } from '../render/embed';
import { lucideIcon } from '../render/icons';
import type { RenderHandle } from '../render/types';
import { embedKind, isExternalUrl, type EmbedSize } from '../syntax/patterns';
import { toggleTaskAt } from '../cm/formatting';
import { ctxOf } from './context';
import { brokenImagePlaceholder, watchImageErrors } from '../render/images';
import { UNSUPPORTED_DIAGRAMS } from '../render/plugins/fence';
import { beginEmbedEdit, detachEditingFrame, editingFrame, embedEditability, embedNear, entryFromClick, type EntryPoint } from '../embed/host';

export class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }
  eq(other: BulletWidget): boolean {
    return other.depth === this.depth;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'lp-bullet';
    el.dataset.depth = String(this.depth % 3);
    el.setAttribute('aria-hidden', 'true');
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

export class CheckboxWidget extends WidgetType {
  constructor(readonly status: string) {
    super();
  }
  eq(other: CheckboxWidget): boolean {
    return other.status === this.status;
  }
  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'lp-task-checkbox task-list-item-checkbox';
    box.checked = this.status !== ' ';
    box.dataset.task = this.status;
    box.setAttribute('aria-label', 'Toggle task');
    box.addEventListener('mousedown', (e) => e.preventDefault());
    box.addEventListener('click', (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(box);
      const change = toggleTaskAt(view.state, pos);
      if (change) view.dispatch({ changes: change, userEvent: 'input.toggle' });
    });
    return box;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

export class HrWidget extends WidgetType {
  eq(): boolean {
    return true;
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = 'lp-hr';
    el.appendChild(document.createElement('hr'));
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

/** Label and copy button on the opening fence line of a code block. */
export class CodeHeaderWidget extends WidgetType {
  constructor(readonly lang: string) {
    super();
  }
  eq(other: CodeHeaderWidget): boolean {
    return other.lang === this.lang;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span');
    el.className = 'lp-code-header';
    if (UNSUPPORTED_DIAGRAMS.has(this.lang.toLowerCase())) {
      const note = el.appendChild(document.createElement('span'));
      note.className = 'md-code-note';
      note.textContent = 'Diagram type not supported';
    }
    if (this.lang) {
      const label = el.appendChild(document.createElement('span'));
      label.className = 'lp-code-lang';
      label.textContent = this.lang;
    }
    const btn = el.appendChild(document.createElement('button'));
    btn.className = 'lp-code-copy';
    btn.type = 'button';
    btn.title = 'Copy code';
    btn.setAttribute('aria-label', 'Copy code');
    btn.appendChild(lucideIcon('copy', 14));
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(el);
      const first = view.state.doc.lineAt(pos);
      const lines: string[] = [];
      const fence = /^\s*(`{3,}|~{3,})/.exec(first.text)?.[1] ?? '```';
      for (let n = first.number + 1; n <= view.state.doc.lines; n++) {
        const t = view.state.doc.line(n).text;
        if (t.trim().startsWith(fence[0].repeat(fence.length))) break;
        lines.push(t);
      }
      void navigator.clipboard?.writeText(lines.join('\n'));
      btn.replaceChildren(lucideIcon('check', 14));
      setTimeout(() => btn.replaceChildren(lucideIcon('copy', 14)), 1500);
    });
    return el;
  }
  ignoreEvent(): boolean {
    return true;
  }
}

export class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean) {
    super();
  }
  eq(other: MathWidget): boolean {
    return other.tex === this.tex && other.display === this.display;
  }
  /** Rows times the height of a row with fractions or limits, plus the block padding; KaTeX loads lazily, so this reserves the space. */
  get estimatedHeight(): number {
    if (!this.display) return -1;
    const rows = this.tex.split(/\\\\/).length;
    const tall = /\\(?:c?frac|dfrac|sum|int|prod|begin)|[_^]/.test(this.tex);
    return Math.round(28 + rows * (tall ? 50 : 30));
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement(this.display ? 'div' : 'span');
    el.className = this.display ? 'lp-math lp-math-block md-math md-math-block' : 'lp-math md-math';
    el.textContent = this.tex;
    if (this.display) el.style.minHeight = `${this.estimatedHeight}px`;
    void renderMath(this.tex, el, this.display).then(() => {
      el.style.minHeight = '';
      view.requestMeasure();
    });
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

export class MermaidWidget extends WidgetType {
  constructor(readonly source: string) {
    super();
  }
  eq(other: MermaidWidget): boolean {
    return other.source === this.source;
  }
  get estimatedHeight(): number {
    return 200;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('div');
    el.className = 'lp-mermaid md-mermaid';
    void renderMermaid(this.source, el).then(() => view.requestMeasure());
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}

const INTERACTIVE = 'a, button, input, summary, video, audio, iframe, .md-callout-title, .md-embed-base, .md-embed-canvas';

/**
 * `![[target]]` rendered through the reading-view embed renderer. With editing in place on, a
 * click in a note embed's content (or its Edit button) opens it in a nested editor; `editing`
 * marks the widget that holds that editor.
 */
export class EmbedWidget extends WidgetType {
  private handle: RenderHandle | null = null;
  private view: EditorView | null = null;
  constructor(
    readonly linktext: string,
    readonly alias: string | undefined,
    readonly sourcePath: string,
    readonly revealed: boolean,
    readonly editing = false,
    readonly inPlace = false,
  ) {
    super();
  }
  eq(other: EmbedWidget): boolean {
    return other.linktext === this.linktext && other.alias === this.alias && other.sourcePath === this.sourcePath && other.revealed === this.revealed
      && other.editing === this.editing && other.inPlace === this.inPlace;
  }
  get estimatedHeight(): number {
    return embedKind(this.linktext) === 'image' ? 200 : embedKind(this.linktext) === 'note' ? 160 : 60;
  }
  toDOM(view: EditorView): HTMLElement {
    if (this.editing) {
      this.view = view;
      return editingFrame(view, this.linktext, this.alias);
    }
    const kind = embedKind(this.linktext);
    const el = document.createElement('div');
    el.className = `lp-embed lp-embed-${kind}${this.revealed ? ' is-revealed' : ''}`;
    const ctx = ctxOf(view.state);
    const app = ctx.app;
    if (!app) {
      el.textContent = this.linktext;
      return el;
    }
    const ed = this.inPlace ? embedEditability(view.state, this.linktext) : null;
    const open = (entry: EntryPoint) => {
      let pos: number;
      try {
        pos = view.posAtDOM(el);
      } catch {
        return;
      }
      const span = embedNear(view.state, pos);
      if (span) void beginEmbedEdit(view, span, entry);
    };
    this.handle = renderEmbed(app, this.linktext, this.sourcePath, el, {
      alias: this.alias,
      depth: (ctx.embedDepth ?? 0) + 1,
      visited: new Set([...(ctx.embedChain ?? []), ctx.path()]),
      edit: ed?.editable ? { onEdit: () => open('start') } : ed?.reason ? { readOnly: ed.reason } : undefined,
      onUpdate: () => view.requestMeasure(),
    });
    void this.handle.done.then(() => view.requestMeasure());
    el.addEventListener('load', () => view.requestMeasure(), true);
    if (ed?.editable) {
      el.classList.add('is-editable');
      el.addEventListener('mousedown', (e) => {
        const t = e.target as HTMLElement;
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        if (!t.closest('.md-embed-content') || !el.querySelector(':scope > .md-embed') || t.closest(INTERACTIVE)) return;
        e.preventDefault();
        const content = el.querySelector<HTMLElement>(':scope > .md-embed > .md-embed-content');
        open(content ? entryFromClick(content, e) : { x: e.clientX, y: e.clientY });
      });
    }
    return el;
  }
  destroy(dom: HTMLElement): void {
    this.handle?.dispose();
    this.handle = null;
    if (this.editing && this.view) detachEditingFrame(this.view, dom);
  }
  ignoreEvent(e: Event): boolean {
    if (this.editing) return true;
    const t = e.target as HTMLElement;
    // A click in an editable note embed opens its editor (handled on the widget); the host must not move its cursor.
    if (e.type === 'mousedown' && t.closest('.lp-embed.is-editable .md-embed-content')) return true;
    // Base and canvas embeds are interactive surfaces; clicks there must not move the cursor into the source.
    return e.type !== 'mousedown' || !!t.closest(INTERACTIVE);
  }
}

/** `![alt](url)` images. Vault paths go through the vault's resource URLs. */
export class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly size: EmbedSize | null, readonly revealed: boolean) {
    super();
  }
  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.size?.width === this.size?.width && other.size?.height === this.size?.height && other.revealed === this.revealed;
  }
  get estimatedHeight(): number {
    return this.size?.height ?? 200;
  }
  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span');
    wrap.className = `lp-image${this.revealed ? ' is-revealed' : ''}`;
    const img = wrap.appendChild(document.createElement('img'));
    img.alt = this.alt;
    // Decode off the main thread so scrolling past large images does not stall typing.
    img.decoding = 'async';
    if (this.size?.width) img.width = this.size.width;
    if (this.size?.height) img.height = this.size.height;
    img.addEventListener('load', () => view.requestMeasure());
    watchImageErrors(img, () => view.requestMeasure());
    const ctx = ctxOf(view.state);
    if (isExternalUrl(this.src) || this.src.startsWith('data:')) {
      img.src = this.src;
    } else if (ctx.app) {
      const target = decodeURI(this.src.replace(/^<|>$/g, ''));
      const path = ctx.resolve(target) ?? target;
      void ctx.app.vault.resourceUrl(path).then((url) => (img.src = url)).catch(() => {
        wrap.classList.add('is-unresolved');
        img.replaceWith(brokenImagePlaceholder(document, this.src, this.alt));
        view.requestMeasure();
      });
    }
    return wrap;
  }
  ignoreEvent(e: Event): boolean {
    // A click on a rendered image opens it larger; clicking beside it places the cursor.
    return !this.revealed && (e.type === 'mousedown' || e.type === 'click') && (e.target as HTMLElement).tagName === 'IMG';
  }
}

/** Replaces text with a different visible string (wikilink display for "Note#Heading"). */
export class TextWidget extends WidgetType {
  constructor(readonly text: string, readonly className: string, readonly attrs: Record<string, string> = {}) {
    super();
  }
  eq(other: TextWidget): boolean {
    return other.text === this.text && other.className === this.className && JSON.stringify(other.attrs) === JSON.stringify(this.attrs);
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span');
    el.className = this.className;
    el.textContent = this.text;
    for (const [k, v] of Object.entries(this.attrs)) el.setAttribute(k, v);
    return el;
  }
  ignoreEvent(): boolean {
    return false;
  }
}
