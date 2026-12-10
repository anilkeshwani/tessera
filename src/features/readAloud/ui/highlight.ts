import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { createEffect, createSignal, on, onCleanup, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { registerEditorExtension, registerReadingExtension, type ReadingSurface } from '@/editor/extensionSlot';
import { lineAt, lineStarts } from '@/editor/view/readingFindMatch';
import type { ReadAloudController } from '../controller';
import { readSettings } from '../settings';
import { unitAt } from '../text/prepare';
import type { SpokenUnit } from '../text/types';

/**
 * Marks the sentence being read in live preview and source mode (a CodeMirror decoration) and in
 * reading view (a CSS custom highlight over the rendered text, which leaves the DOM untouched).
 * The view follows the sentence until the user scrolls by hand; then the player offers a way back.
 */

const setSentence = StateEffect.define<{ from: number; to: number } | null>();
const sentenceMark = Decoration.mark({ class: 'ra-sentence' });

const sentenceField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setSentence)) continue;
      const len = tr.state.doc.length;
      const v = e.value;
      deco = v && v.from < v.to && v.to <= len ? Decoration.set([sentenceMark.range(v.from, v.to)]) : Decoration.none;
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const HIGHLIGHT = 'read-aloud';
const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Letters and digits only, lowercased, with a map back to positions in the original string. */
export function foldLoose(s: string): { text: string; pos: number[] } {
  let text = '';
  const pos: number[] = [];
  for (let i = 0; i < s.length; ) {
    const cp = s.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    if (/[\p{L}\p{N}]/u.test(ch)) {
      const low = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
      for (const c of low) {
        text += c;
        pos.push(i);
      }
    }
    i += ch.length;
  }
  return { text, pos };
}

/**
 * Finds the sentence `needle` in `hay` (rendered text) and returns its range there. Rendered text
 * can carry extras the source lacks (footnote numbers, math glyphs), so when the whole sentence is
 * not found the range runs from its first words to its last words. `near` (0 to 1) prefers the
 * occurrence closest to that relative position.
 */
export function locateSentence(hay: string, needle: string, near = 0): { from: number; to: number } | null {
  const h = foldLoose(hay);
  const n = foldLoose(needle).text;
  if (!n || !h.text) return null;
  const pick = (cands: number[]) => {
    if (!cands.length) return -1;
    const target = near * h.text.length;
    return cands.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
  };
  const all = (q: string, from = 0) => {
    const out: number[] = [];
    for (let i = h.text.indexOf(q, from); i >= 0; i = h.text.indexOf(q, i + 1)) out.push(i);
    return out;
  };
  // Folding drops punctuation, so the sentence's closing marks are added back when the page has them.
  const close = /[^\p{L}\p{N}\s]+$/u.exec(needle.trimEnd())?.[0] ?? '';
  const toRange = (a: number, b: number) => {
    let to = h.pos[b - 1] + 1 + (hay.codePointAt(h.pos[b - 1])! > 0xffff ? 1 : 0);
    for (let i = 0; i < close.length && hay[to] === close[i]; i++) to++;
    return { from: h.pos[a], to };
  };
  const whole = pick(all(n));
  if (whole >= 0) return toRange(whole, whole + n.length);
  const k = Math.min(24, Math.max(4, Math.floor(n.length / 3)));
  const start = pick(all(n.slice(0, k)));
  if (start < 0) return null;
  const tail = n.slice(-k);
  const endAt = h.text.indexOf(tail, start + k);
  if (endAt < 0 || endAt + k - start > n.length * 2 + 40) return toRange(start, start + k);
  return toRange(start, endAt + k);
}

interface TextIndex {
  nodes: Text[];
  starts: number[];
  text: string;
}

const SKIP = '.internal-embed, style, script, .md-properties, [data-frontmatter], .frontmatter-container';

function textIndex(els: HTMLElement[]): TextIndex {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  for (const el of els) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.nodeType === 3 ? NodeFilter.FILTER_ACCEPT : (n as Element).matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP),
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text;
      if (!t.data) continue;
      nodes.push(t);
      starts.push(text.length);
      text += t.data;
    }
    text += ' ';
  }
  return { nodes, starts, text };
}

function domRange(idx: TextIndex, from: number, to: number): Range | null {
  if (!idx.nodes.length) return null;
  const at = (pos: number, end: boolean): [Text, number] => {
    let k = lineAt(idx.starts, pos);
    if (end && k > 0 && idx.starts[k] === pos) k--;
    const node = idx.nodes[k];
    return [node, Math.min(node.data.length, Math.max(0, pos - idx.starts[k]))];
  };
  const r = document.createRange();
  r.setStart(...at(from, false));
  r.setEnd(...at(to, true));
  return r;
}

/** Sections of reading view that hold source lines `a` to `b`. */
function sectionsFor(host: HTMLElement, a: number, b: number): HTMLElement[] {
  return [...host.querySelectorAll<HTMLElement>(':scope > .md-section')].filter((s) => Number(s.dataset.lineEnd) >= a && Number(s.dataset.lineStart) <= b);
}

/** The rendered range of `unit` in a reading surface, or null when its section is not rendered. */
export function readingRange(surface: ReadingSurface, unit: SpokenUnit, starts: number[]): Range | null {
  const a = lineAt(starts, unit.from);
  const b = lineAt(starts, Math.max(unit.from, unit.to - 1));
  const secs = sectionsFor(surface.host, a, b);
  if (!secs.length) return null;
  const idx = textIndex(secs);
  const s0 = Number(secs[0].dataset.lineStart);
  const s1 = Number(secs[secs.length - 1].dataset.lineEnd);
  const srcFrom = starts[s0] ?? 0;
  const srcTo = starts[s1 + 1] ?? srcFrom + 1;
  const near = Math.max(0, Math.min(1, (unit.from - srcFrom) / Math.max(1, srcTo - srcFrom)));
  const m = locateSentence(idx.text, unit.display || unit.speech, near);
  return m ? domRange(idx, m.from, m.to) : null;
}

function inView(rect: DOMRect, box: DOMRect): boolean {
  return rect.bottom > box.top + 24 && rect.top < box.bottom - 48;
}

/**
 * Wires the highlight to the controller. `detached` turns true when the user scrolls the note being
 * read by hand; `reattach` scrolls back and follows again.
 */
export function installHighlight(app: App, ctl: ReadAloudController): { detached: Accessor<boolean>; reattach(): void; dispose(): void } {
  const [detached, setDetached] = createSignal(false);
  const surfaces = new Set<ReadingSurface>();
  let starts: number[] = [];
  let startsFor: SpokenUnit[] | null = null;
  const lineStartsNow = () => {
    const units = ctl.units();
    if (startsFor !== units) {
      starts = lineStarts(ctl.sourceText());
      startsFor = units;
    }
    return starts;
  };
  const registry = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined' ? CSS.highlights : null;

  const editorsFor = (path: string) => app.workspace.leaves().flatMap((l) => (l.editor && l.editor.path === path ? [l.editor.cm] : []));
  const settings = () => readSettings(app);

  const userScroll = (e: Event) => {
    if (!ctl.active()) return;
    if (e.type === 'keydown' && !['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes((e as KeyboardEvent).key)) return;
    setDetached(true);
  };
  const scrollerListeners = new Map<HTMLElement, () => void>();
  const watchScroller = (el: HTMLElement) => {
    if (scrollerListeners.has(el)) return;
    const opts = { passive: true } as const;
    el.addEventListener('wheel', userScroll, opts);
    el.addEventListener('touchmove', userScroll, opts);
    el.addEventListener('keydown', userScroll);
    scrollerListeners.set(el, () => {
      el.removeEventListener('wheel', userScroll);
      el.removeEventListener('touchmove', userScroll);
      el.removeEventListener('keydown', userScroll);
    });
  };

  let retry = 0;
  let painted = new Set<EditorView>();
  const paint = (scroll: boolean) => {
    cancelAnimationFrame(retry);
    const path = ctl.path();
    const unit = ctl.currentUnit();
    const show = !!unit && !!path && settings().highlight;
    const follow = scroll && settings().followScroll && !detached();
    const behavior: ScrollBehavior = reduceMotion() ? 'auto' : 'smooth';
    const views = path ? editorsFor(path) : [];
    for (const v of painted) if (!views.includes(v)) v.dispatch({ effects: setSentence.of(null) });
    painted = new Set(views);
    for (const view of views) {
      watchScroller(view.scrollDOM);
      const range = show ? { from: unit!.from, to: unit!.to } : null;
      const effects: StateEffect<unknown>[] = [setSentence.of(range)];
      if (range && follow && range.to <= view.state.doc.length) {
        const coords = view.coordsAtPos(range.from);
        if (!coords || !inView(new DOMRect(0, coords.top, 1, coords.bottom - coords.top), view.scrollDOM.getBoundingClientRect())) {
          effects.push(EditorView.scrollIntoView(range.from, { y: 'center' }));
        }
      }
      view.dispatch({ effects });
    }
    const hl = registry ? (registry.get(HIGHLIGHT) ?? new Highlight()) : null;
    hl?.clear();
    let missing = false;
    if (unit && path) {
      for (const s of surfaces) {
        if (s.path() !== path || s.root.dataset.mode !== 'reading') continue;
        watchScroller(s.scroll);
        const r = readingRange(s, unit, lineStartsNow());
        if (!r) {
          missing = true;
          if (follow) {
            const line = lineAt(lineStartsNow(), unit.from);
            const sec = [...s.host.querySelectorAll<HTMLElement>(':scope > .md-section')].find((x) => Number(x.dataset.lineEnd) >= line);
            sec?.scrollIntoView({ block: 'center', behavior: 'auto' });
          }
          continue;
        }
        if (show) hl?.add(r);
        if (follow && !inView(r.getBoundingClientRect(), s.scroll.getBoundingClientRect())) {
          const box = s.scroll.getBoundingClientRect();
          const rect = r.getBoundingClientRect();
          s.scroll.scrollTo({ top: s.scroll.scrollTop + rect.top - box.top - box.height / 3, behavior });
        }
      }
    }
    if (registry && hl) {
      if (hl.size) registry.set(HIGHLIGHT, hl);
      else registry.delete(HIGHLIGHT);
    }
    // A section that was not rendered yet usually is one frame after scrolling to it.
    if (missing) retry = requestAnimationFrame(() => paint(false));
  };

  /** Click a sentence in reading view to read from it; Alt-click does the same in the editor. */
  const onReadingClick = (s: ReadingSurface) => (e: MouseEvent) => {
    if (!ctl.active() || s.path() !== ctl.path() || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if ((e.target as Element).closest('a, button, input, textarea, select, .internal-embed, .md-properties, summary')) return;
    if (!window.getSelection()?.isCollapsed) return;
    const caret = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    const ls = lineStartsNow();
    const units = ctl.units();
    // A click past the end of a line lands outside the text, so the sentence on the clicked line counts too.
    let best = -1;
    let bestDx = Infinity;
    for (let i = 0; i < ctl.end(); i++) {
      const r = readingRange(s, units[i], ls);
      if (!r) continue;
      if (caret && r.comparePoint(caret.startContainer, caret.startOffset) === 0) {
        best = i;
        break;
      }
      for (const rect of r.getClientRects()) {
        if (e.clientY < rect.top || e.clientY > rect.bottom) continue;
        const dx = e.clientX < rect.left ? rect.left - e.clientX : e.clientX > rect.right ? e.clientX - rect.right : 0;
        if (dx < bestDx) {
          bestDx = dx;
          best = i;
        }
      }
    }
    if (best >= 0) {
      setDetached(false);
      ctl.seek(best);
    }
  };

  const offReading = registerReadingExtension(app, (surface) => {
    surfaces.add(surface);
    const click = onReadingClick(surface);
    surface.host.addEventListener('click', click);
    return {
      rendered: () => {
        if (ctl.active() && surface.path() === ctl.path()) paint(false);
      },
      dispose: () => {
        surface.host.removeEventListener('click', click);
        surfaces.delete(surface);
      },
    };
  });

  const altClick = EditorView.domEventHandlers({
    mousedown(e, view) {
      if (!e.altKey || e.button !== 0 || !ctl.active()) return false;
      const path = ctl.path();
      if (!path || !editorsFor(path).includes(view)) return false;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos == null) return false;
      e.preventDefault();
      setDetached(false);
      ctl.seek(Math.min(unitAt(ctl.units(), pos), ctl.end() - 1));
      return true;
    },
  });
  const ext: Extension = [sentenceField, altClick];
  const offEditor = registerEditorExtension(app, () => ext);

  createEffect(on([ctl.index, ctl.units, ctl.path], () => paint(true)));
  createEffect(
    on(ctl.status, (s) => {
      if (s === 'idle') setDetached(false);
    }),
  );
  // Switching tabs back to the note shows the highlight there at once.
  createEffect(on(() => app.workspace.activeLeaf()?.viewState(), () => queueMicrotask(() => paint(false)), { defer: true }));

  const dispose = () => {
    cancelAnimationFrame(retry);
    offReading();
    offEditor();
    registry?.delete(HIGHLIGHT);
    for (const off of scrollerListeners.values()) off();
    scrollerListeners.clear();
  };
  onCleanup(dispose);
  return {
    detached,
    reattach: () => {
      setDetached(false);
      paint(true);
    },
    dispose,
  };
}
