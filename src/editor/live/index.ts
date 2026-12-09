import { openExternalUrl } from '@/core/urls';
import { Decoration, EditorView, keymap, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { Prec } from '@codemirror/state';
import { enterProperties } from './header';
import type { Extension, Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { platform } from '@/platform/platform';
import type { App } from '@/core/app';
import { inlinePreview } from './inline';
import { blockField } from './blocks';
import { footnoteNumbers } from './footnoteNumbers';
import { backlinksFooter } from './backlinksFooter';
import { ctxOf, touches } from './context';
import { installHoverPreview } from '../render/hover';
import { installImageZoom } from '../render/images';
import { embedEditing } from '../embed/host';
import { typedLinkLabels } from './typedLinkLabels';
import { liveProtoExtension } from './proto';

export const imageZoom = ViewPlugin.define((view) => ({ destroy: installImageZoom(view.contentDOM, '.lp-image img, .lp-embed-image img') }));

export function isModEvent(e: MouseEvent | KeyboardEvent): boolean {
  return platform.isApple ? e.metaKey : e.ctrlKey;
}

/** Opens a link as written in a note, honoring modifier keys for the target. */
export function openLinkFromEvent(app: App, href: string, sourcePath: string, e: MouseEvent | null): void {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
    // A note is untrusted input: only web and mail links leave the app.
    openExternalUrl(href);
    return;
  }
  const mod = !!e && isModEvent(e);
  const target = mod && e!.altKey ? 'split-right' : mod || e?.button === 1 ? 'tab' : 'current';
  void app.workspace.openLink(href, sourcePath, { target });
}

/** Runs a tag search: the search feature's command when registered, plus a window event. */
export function searchTag(app: App, tag: string): void {
  const query = `tag:${tag.startsWith('#') ? tag : '#' + tag}`;
  if (app.commands.get('search:open')) app.commands.execute('search:open');
  window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query } }));
}

const clickHandlers = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (e.button !== 0 && e.button !== 1) return false;
    const target = e.target as HTMLElement;
    const app = ctxOf(view.state).app;
    if (!app) return false;
    const link = target.closest<HTMLElement>('.lp-link[data-href]');
    const tag = link ? null : target.closest<HTMLElement>('.lp-tag[data-tag]');
    const el = link ?? tag;
    if (!el) return false;
    let pos: number;
    try {
      pos = view.posAtDOM(el);
    } catch {
      return false;
    }
    const revealed = touches(view.state, pos, pos + (el.textContent?.length ?? 0));
    if (revealed && !isModEvent(e) && e.button === 0) return false;
    e.preventDefault();
    if (link) openLinkFromEvent(app, link.dataset.href!, ctxOf(view.state).path(), e);
    else searchTag(app, tag!.dataset.tag!);
    return true;
  },
});

/** First line of the code block a hovered line belongs to, which holds the copy button. */
function codeBlockHead(line: Element | null): Element | null {
  for (let l = line; l && l.classList.contains('lp-code-line'); l = l.previousElementSibling) {
    if (l.classList.contains('lp-code-first')) return l;
  }
  return null;
}

// The copy button shows while the pointer is anywhere over its code block, as in reading view.
let hoveredCode: Element | null = null;
const codeHover = EditorView.domEventHandlers({
  mouseover(e) {
    const head = codeBlockHead((e.target as Element | null)?.closest?.('.cm-line') ?? null);
    if (head === hoveredCode) return false;
    hoveredCode?.classList.remove('is-code-hover');
    head?.classList.add('is-code-hover');
    hoveredCode = head;
    return false;
  },
  mouseleave() {
    hoveredCode?.classList.remove('is-code-hover');
    hoveredCode = null;
    return false;
  },
});

export const hoverPlugin = ViewPlugin.define((view) => {
  const app = ctxOf(view.state).app;
  const off = app ? installHoverPreview(app, view.contentDOM, () => ctxOf(view.state).path(), { editor: true }) : () => {};
  return { destroy: off };
});

/** Everything live preview adds on top of the source editor. */
export function livePreview(): Extension {
  return [Prec.highest(keymap.of([{ key: 'ArrowUp', run: enterProperties }])), embedEditing(), blockField, footnoteNumbers, inlinePreview, typedLinkLabels, clickHandlers, codeHover, hoverPlugin, imageZoom, backlinksFooter, liveProtoExtension(), EditorView.editorAttributes.of({ class: 'is-live-preview' })];
}

/** Link handling that source mode keeps: Mod+click opens links. */
export const sourceLinkClicks = EditorView.domEventHandlers({
  mousedown(e, view) {
    if (!isModEvent(e)) return false;
    const app = ctxOf(view.state).app;
    if (!app) return false;
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
    if (pos === null) return false;
    const href = linkAt(view, pos);
    if (!href) return false;
    e.preventDefault();
    openLinkFromEvent(app, href, ctxOf(view.state).path(), e);
    return true;
  },
});

/** Link text of the wikilink, embed or Markdown link at `pos`, or null. */
export function linkAt(view: EditorView, pos: number): string | null {
  const line = view.state.doc.lineAt(pos);
  const col = pos - line.from;
  const text = line.text;
  for (const m of text.matchAll(/!?\[\[([^\]]+)\]\]|\[[^\]]*\]\(\s*(<[^>]*>|[^\s)]+)[^)]*\)|(https?:\/\/[^\s)>\]]+)/g)) {
    const start = m.index!;
    if (col < start || col > start + m[0].length) continue;
    if (m[1] !== undefined) {
      const inner = m[1];
      const bar = inner.search(/\\?\|/);
      return (bar < 0 ? inner : inner.slice(0, bar)).trim();
    }
    if (m[2] !== undefined) {
      const raw = m[2].replace(/^<|>$/g, '');
      try {
        return /^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : decodeURI(raw);
      } catch {
        return raw;
      }
    }
    return m[3];
  }
  return null;
}

/** Source mode keeps fenced and indented code visually distinct with line backgrounds. */
export const sourceCodeLines = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = this.build(u.view);
    }
    build(view: EditorView): DecorationSet {
      const out: Range<Decoration>[] = [];
      const doc = view.state.doc;
      for (const { from, to } of view.visibleRanges) {
        syntaxTree(view.state).iterate({
          from,
          to,
          enter: (n) => {
            if (n.name !== 'FencedCode' && n.name !== 'CodeBlock') return;
            const first = doc.lineAt(n.from).number;
            const last = doc.lineAt(n.to).number;
            for (let l = Math.max(first, doc.lineAt(from).number); l <= Math.min(last, doc.lineAt(to).number); l++) {
              const cls = `lp-code-line${l === first ? ' lp-code-first' : ''}${l === last ? ' lp-code-last' : ''}`;
              out.push(Decoration.line({ class: cls }).range(doc.line(l).from));
            }
            return false;
          },
        });
      }
      return Decoration.set(out, true);
    }
  },
  { decorations: (p) => p.decorations },
);
