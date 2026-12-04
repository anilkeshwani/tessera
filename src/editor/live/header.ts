import { WidgetType, type EditorView } from '@codemirror/view';
import { createSignal, type Setter } from 'solid-js';
import { mountProperties, type PropertiesHandle } from '../properties/Properties';
import { updateFrontmatter } from '../deps';
import { minimalChange } from '../doc/registry';
import { ctxOf } from './context';
import { basename, dirname, joinPath, sanitizeFileName, stem } from '@/core/path';

interface HeaderState {
  setYaml: Setter<string>;
  dispose: () => void;
  title: HTMLElement | null;
}

const STATE = new WeakMap<HTMLElement, HeaderState>();
const HANDLES = new WeakMap<EditorView, PropertiesHandle>();

/** Applies a frontmatter mutation to the editor's document through the shared YAML writer. */
export function updateDocFrontmatter(view: EditorView, mutator: (fm: Record<string, unknown>) => void): void {
  const text = view.state.doc.toString();
  const next = updateFrontmatter(text, mutator);
  const change = minimalChange(text, next);
  if (change) view.dispatch({ changes: change, userEvent: 'input.properties' });
}

/** "Add property": focuses a new row in the widget, creating frontmatter when the note has none. */
export function addProperty(view: EditorView): void {
  const handle = HANDLES.get(view);
  if (handle && view.dom.contains(document.querySelector('.pp-root'))) {
    handle.addProperty();
    return;
  }
  const text = view.state.doc.toString();
  if (!/^---\r?\n/.test(text)) {
    view.dispatch({ changes: { from: 0, insert: '---\n\n---\n' }, selection: { anchor: 4 } });
  }
  requestAnimationFrame(() => {
    const h = HANDLES.get(view);
    if (h) h.addProperty();
    else view.focus();
  });
}

/** Inline title and Properties block at the top of a note in live preview. */
export class HeaderWidget extends WidgetType {
  constructor(readonly showTitle: boolean, readonly showProps: boolean, readonly yaml: string | null) {
    super();
  }

  eq(other: HeaderWidget): boolean {
    return other.showTitle === this.showTitle && other.showProps === this.showProps && other.yaml === this.yaml;
  }

  updateDOM(dom: HTMLElement): boolean {
    const st = STATE.get(dom);
    if (!st) return false;
    if (!!st.title !== this.showTitle) return false;
    if ((this.showProps && this.yaml !== null) !== dom.classList.contains('has-properties')) return false;
    st.setYaml(this.yaml ?? '');
    return true;
  }

  /** A caret inside the replaced frontmatter would be drawn as tall as the whole widget; a zero-height rect hides it. */
  coordsAt(dom: HTMLElement): { left: number; right: number; top: number; bottom: number } {
    const r = dom.getBoundingClientRect();
    return { left: r.left, right: r.left, top: r.top, bottom: r.top };
  }

  get estimatedHeight(): number {
    return (this.showTitle ? 60 : 0) + (this.showProps && this.yaml !== null ? 40 + this.yaml.split('\n').length * 34 : 0);
  }

  toDOM(view: EditorView): HTMLElement {
    const ctx = ctxOf(view.state);
    const wrap = document.createElement('div');
    wrap.className = 'lp-header';
    let title: HTMLElement | null = null;
    if (this.showTitle) {
      title = wrap.appendChild(document.createElement('div'));
      title.className = 'lp-inline-title';
      title.contentEditable = 'true';
      title.spellcheck = false;
      title.setAttribute('role', 'textbox');
      title.setAttribute('aria-label', 'Note title');
      const label = () => ctx.app?.titles?.get()?.displayTitle(ctxOf(view.state).path()) ?? stem(ctxOf(view.state).path());
      title.textContent = label();
      title.title = 'Click to rename the file';
      const el = title;
      let editing = false;
      el.addEventListener('focus', () => {
        editing = true;
        el.textContent = stem(ctxOf(view.state).path());
      });
      const commit = async () => {
        if (!editing) return;
        editing = false;
        const app = ctx.app;
        const path = ctxOf(view.state).path();
        const name = sanitizeFileName(el.textContent ?? '');
        el.textContent = label();
        if (!app || !name || name === stem(path)) {
          return;
        }
        const ext = basename(path).slice(stem(path).length);
        const target = joinPath(dirname(path), name + ext);
        try {
          await app.files.rename(path, target);
        } catch (err) {
          el.textContent = label();
          app.ui.notice(`Could not rename: ${err instanceof Error ? err.message : String(err)}`, { kind: 'error' });
        }
      };
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.shiftKey)) {
          e.preventDefault();
          void commit();
          view.focus();
          view.dispatch({ selection: { anchor: this.yaml !== null ? skipFrontmatter(view) : 0 } });
        } else if (e.key === 'Escape') {
          editing = false;
          el.textContent = label();
          el.blur();
        }
        e.stopPropagation();
      });
      el.addEventListener('blur', () => void commit());
      el.addEventListener('paste', (e) => {
        e.preventDefault();
        document.execCommand('insertText', false, (e.clipboardData?.getData('text/plain') ?? '').replace(/\s+/g, ' '));
      });
    }
    const [yaml, setYaml] = createSignal(this.yaml ?? '');
    let dispose = () => {};
    if (this.showProps && this.yaml !== null && ctx.app) {
      wrap.classList.add('has-properties');
      const host = wrap.appendChild(document.createElement('div'));
      host.className = 'lp-properties';
      dispose = mountProperties(host, {
        app: ctx.app,
        document: true,
        onEscape: () => { view.dispatch({ selection: { anchor: skipFrontmatter(view) }, scrollIntoView: true }); view.focus(); },
        yaml,
        sourcePath: () => ctxOf(view.state).path(),
        update: (fn) => updateDocFrontmatter(view, fn),
        ref: (h) => HANDLES.set(view, h),
      });
    }
    STATE.set(wrap, { setYaml, dispose, title });
    return wrap;
  }

  destroy(dom: HTMLElement): void {
    STATE.get(dom)?.dispose();
    STATE.delete(dom);
  }

  ignoreEvent(): boolean {
    return true;
  }
}

export function skipFrontmatter(view: EditorView): number {
  const doc = view.state.doc;
  for (let n = 2; n <= doc.lines; n++) {
    const t = doc.line(n).text.trimEnd();
    if (t === '---' || t === '...') return n < doc.lines ? doc.line(n + 1).from : doc.line(n).to;
  }
  return doc.length;
}

export function enterProperties(view: EditorView): boolean {
  const handle = HANDLES.get(view);
  if (!handle || !view.dom.querySelector('.lp-properties .pp') || !view.state.selection.main.empty) return false;
  const first = skipFrontmatter(view);
  if (view.state.doc.lineAt(view.state.selection.main.head).from !== first) return false;
  const above = view.moveVertically(view.state.selection.main, false);
  if (above.head >= first && above.head < view.state.selection.main.head) return false;
  handle.focusFirst();
  return true;
}

/** Keeps the inline title text in sync after a rename. */
export function refreshInlineTitle(view: EditorView, path: string): void {
  for (const el of view.dom.querySelectorAll<HTMLElement>('.lp-inline-title')) {
    if (document.activeElement !== el) el.textContent = ctxOf(view.state).app?.titles?.get()?.displayTitle(path) ?? stem(path);
  }
}
