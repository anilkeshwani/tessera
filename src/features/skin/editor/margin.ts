import { EditorSelection } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { EditorView, ViewPlugin, type PluginValue, type ViewUpdate } from '@codemirror/view';
import type { App } from '@/core/app';
import { registerEditorExtension, registerReadingExtension, type ReadingDecoration, type ReadingSurface } from '@/editor/extensionSlot';
import { findFootnoteRefs, plainInline, scanFootnoteDefs, stackNotes, type FootnoteDef } from './marginModel';
import { footnoteNumbers } from '@/editor/live/footnoteNumbers';
import './margin.css';

/** Set on a `.md-view` while it is wide enough for the margin column. */
const WIDE_ATTR = 'data-margin-wide';
const DEFS_DEBOUNCE_MS = 300;

function pxToken(el: Element, name: string, fallback: number): number {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(v) ? v : fallback;
}

// One observer per `.md-view`, shared by its editor and its reading view.
const wideWatch = new WeakMap<HTMLElement, { users: number; ro: ResizeObserver; listeners: Set<(wide: boolean) => void> }>();

/**
 * Keeps `data-margin-wide` on `mdView` while its width reaches `--margin-breakpoint`. A token cannot
 * be a container query condition, so the width is compared here, off the typing path.
 */
function watchWide(mdView: HTMLElement, onChange: (wide: boolean) => void): () => void {
  let w = wideWatch.get(mdView);
  if (!w) {
    const listeners = new Set<(wide: boolean) => void>();
    const ro = new ResizeObserver((entries) => {
      if (wideWatch.get(mdView)?.ro !== ro || !entries.length) return;
      const width = entries[entries.length - 1].contentRect.width;
      const wide = width >= pxToken(mdView, '--margin-breakpoint', 960);
      if (wide === mdView.hasAttribute(WIDE_ATTR)) return;
      mdView.toggleAttribute(WIDE_ATTR, wide);
      for (const l of listeners) l(wide);
    });
    ro.observe(mdView);
    w = { users: 0, ro, listeners };
    wideWatch.set(mdView, w);
  }
  w.users++;
  w.listeners.add(onChange);
  const entry = w;
  return () => {
    entry.listeners.delete(onChange);
    if (--entry.users > 0) return;
    entry.ro.disconnect();
    wideWatch.delete(mdView);
    mdView.removeAttribute(WIDE_ATTR);
  };
}

interface NoteEl {
  el: HTMLElement;
  key: string;
  text: string;
  height: number;
  top: number;
}

/** Creates or updates the note element for one footnote. */
function fillNote(el: HTMLElement, num: string, text: string): void {
  el.replaceChildren();
  const n = el.appendChild(document.createElement('span'));
  n.className = 'skin-margin-num';
  n.textContent = num;
  el.append(plainInline(text));
}

/** Reuses note elements by key so a note being clicked or hovered keeps its DOM across updates. */
function syncNotes(col: HTMLElement, notes: Map<string, NoteEl>, want: { key: string; num: string; text: string }[], observer: ResizeObserver, make: (key: string) => HTMLElement): NoteEl[] {
  const keep = new Set(want.map((w) => w.key));
  for (const [k, n] of notes) if (!keep.has(k)) {
    observer.unobserve(n.el);
    n.el.remove();
    notes.delete(k);
  }
  return want.map((w) => {
    let n = notes.get(w.key);
    if (!n) {
      n = { el: make(w.key), key: w.key, text: '', height: 0, top: NaN };
      col.appendChild(n.el);
      observer.observe(n.el);
      notes.set(w.key, n);
    }
    if (n.text !== w.num + '\0' + w.text) {
      fillNote(n.el, w.num, w.text);
      n.text = w.num + '\0' + w.text;
      n.height = 0;
    }
    return n;
  });
}

// ---------------------------------------------------------------- Live preview

interface Measured {
  wide: boolean;
  left: number;
  width: number;
  floor: number;
  gap: number;
  wants: { key: string; num: string; text: string; want: number }[];
  heights: Map<string, number>;
}

export class MarginLayer implements PluginValue {
  private destroyed = false;
  private noteObserver = new ResizeObserver((entries) => {
    if (this.destroyed) return;
    for (const entry of entries) {
      const n = this.notes.get((entry.target as HTMLElement).dataset.key ?? '');
      if (n?.el === entry.target) n.height = 0;
    }
    this.geo = null;
    this.view.requestMeasure(this.measureReq);
  });
  private col: HTMLElement;
  private notes = new Map<string, NoteEl>();
  private defs: Map<string, FootnoteDef>;
  private defsTimer: ReturnType<typeof setTimeout> | undefined;
  private wide = false;
  private unwatch: (() => void) | null = null;
  private measureReq = { key: this, read: () => this.read(), write: (m: Measured) => this.write(m) };
  /** Token values and padding, read again only when the editor's geometry changes. */
  private geo: { gutter: number; width: number; gap: number; padRight: number } | null = null;

  constructor(private view: EditorView) {
    this.defs = scanFootnoteDefs(view.state.doc.iterLines());
    this.col = document.createElement('div');
    this.col.className = 'skin-margin-col';
    this.col.setAttribute('aria-label', 'Margin notes');
    view.scrollDOM.appendChild(this.col);

    this.col.addEventListener('mousedown', (e) => this.onClick(e));
    this.col.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') this.onClick(e);
    });
    view.requestMeasure(this.measureReq);
  }

  update(u: ViewUpdate): void {
    if (this.destroyed) return;
    if (u.geometryChanged) this.geo = null;
    if (u.docChanged) {
      clearTimeout(this.defsTimer);
      this.defsTimer = setTimeout(() => {
        this.defs = scanFootnoteDefs(this.view.state.doc.iterLines());
        this.view.requestMeasure(this.measureReq);
      }, DEFS_DEBOUNCE_MS);
    }
    if (this.wide && (u.docChanged || u.viewportChanged || u.geometryChanged || u.heightChanged || syntaxTree(u.startState) !== syntaxTree(u.state))) this.view.requestMeasure(this.measureReq);
  }

  /** The editor joins the page after its plugins start, so its `.md-view` is found on the first measure. */
  private watch(): void {
    if (this.destroyed) return;
    const mdView = this.view.dom.closest<HTMLElement>('.md-view');
    if (!mdView) return;
    this.wide = mdView.hasAttribute(WIDE_ATTR);
    this.unwatch = watchWide(mdView, (wide) => {
      if (this.destroyed) return;
      this.wide = wide;
      this.geo = null;
      this.view.requestMeasure(this.measureReq);
    });
  }

  private read(): Measured {
    if (this.destroyed) return { wide: false, left: 0, width: 0, floor: 0, gap: 0, wants: [], heights: new Map() };
    const view = this.view;
    if (!this.unwatch) this.watch();
    const out: Measured = { wide: this.wide, left: 0, width: 0, floor: 0, gap: 0, wants: [], heights: new Map() };
    if (!this.wide) return out;
    const scroller = view.scrollDOM.getBoundingClientRect();
    const content = view.contentDOM.getBoundingClientRect();
    const geo = (this.geo ??= {
      gutter: pxToken(view.dom, '--margin-gutter', 48),
      width: pxToken(view.dom, '--margin-col', 228),
      gap: pxToken(view.dom, '--margin-note-gap', 12),
      padRight: parseFloat(getComputedStyle(view.contentDOM).paddingRight) || 0,
    });
    const docTop = view.documentTop - scroller.top + view.scrollDOM.scrollTop;
    const gutter = geo.gutter;
    out.left = content.right - geo.padRight - scroller.left + view.scrollDOM.scrollLeft + gutter;
    out.width = geo.width;
    out.gap = geo.gap;
    const props = view.contentDOM.querySelector<HTMLElement>('.lp-header .lp-properties');
    out.floor = props ? props.getBoundingClientRect().bottom - scroller.top + view.scrollDOM.scrollTop + gutter / 2 : 0;
    const doc = view.state.doc;
    const seen = new Set<string>();
    for (const r of view.visibleRanges) {
      for (const ref of findFootnoteRefs(doc.sliceString(r.from, r.to), r.from, this.defs, syntaxTree(view.state))) {
        const key = ref.label !== null ? `l:${ref.label}` : `i:${ref.pos}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const text = ref.label !== null ? this.defs.get(ref.label)!.text : ref.text ?? '';
        const numbers = view.state.field(footnoteNumbers, false);
        const n = ref.label !== null ? numbers?.byLabel.get(ref.label) : numbers?.byPos.get(ref.pos);
        out.wants.push({ key, num: n !== undefined ? String(n) : ref.label ?? '*', text, want: docTop + view.lineBlockAt(ref.pos).top });
      }
    }
    for (const [k, n] of this.notes) if (n.height === 0 && n.el.isConnected) out.heights.set(k, n.el.offsetHeight);
    return out;
  }

  private write(m: Measured): void {
    if (this.destroyed) return;
    this.col.hidden = !m.wide;
    if (!m.wide) {
      this.noteObserver.disconnect();
      for (const n of this.notes.values()) n.el.remove();
      this.notes.clear();
      return;
    }
    for (const [k, h] of m.heights) {
      const n = this.notes.get(k);
      if (n) n.height = h;
    }
    this.col.style.transform = `translateX(${m.left}px)`;
    this.col.style.width = `${m.width}px`;
    const els = syncNotes(this.col, this.notes, m.wants, this.noteObserver, (key) => {
      const el = document.createElement('div');
      el.className = 'skin-margin-note';
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      el.dataset.key = key;
      return el;
    });
    const tops = stackNotes(els.map((n, i) => ({ want: m.wants[i].want, height: n.height })), m.floor, m.gap);
    let unmeasured = false;
    els.forEach((n, i) => {
      if (n.height === 0) unmeasured = true;
      if (n.top === tops[i]) return;
      n.top = tops[i];
      n.el.style.transform = `translateY(${tops[i]}px)`;
    });
    // New notes are measured on the next pass, then stacked with their real heights.
    if (unmeasured) this.view.requestMeasure(this.measureReq);
  }

  /** Clicking a footnote puts the caret at the start of its definition's text. */
  private onClick(e: Event): void {
    const el = (e.target as Element).closest<HTMLElement>('.skin-margin-note');
    const key = el?.dataset.key;
    if (!key) return;
    e.preventDefault();
    const view = this.view;
    let at: number | null = null;
    if (key.startsWith('l:')) at = scanFootnoteDefs(view.state.doc.iterLines()).get(key.slice(2))?.textFrom ?? null;
    else at = Number(key.slice(2)) + 2;
    if (at === null || at > view.state.doc.length) return;
    view.dispatch({ selection: EditorSelection.cursor(at), effects: EditorView.scrollIntoView(at, { y: 'center' }) });
    view.focus();
  }

  destroy(): void {
    this.destroyed = true;
    clearTimeout(this.defsTimer);
    this.noteObserver.disconnect();
    this.unwatch?.();
    this.col.remove();
  }
}

const marginLayer = ViewPlugin.fromClass(MarginLayer);

// ---------------------------------------------------------------- Reading view

interface ReadingNote {
  el: HTMLElement;
  marker: Comment;
  number: HTMLElement;
  tabIndex: string | null;
  top: number;
}

export function readingMargin(s: ReadingSurface): ReadingDecoration {
  const col = document.createElement('ol');
  col.className = 'skin-margin-col';
  col.setAttribute('aria-label', 'Margin notes');
  const notes = new Map<string, ReadingNote>();
  let wide = s.root.hasAttribute(WIDE_ATTR);
  let frame = 0;
  let destroyed = false;

  const restore = () => {
    for (const n of notes.values()) {
      ro.unobserve(n.el);
      n.marker.replaceWith(n.el);
      n.number.remove();
      n.el.classList.remove('skin-margin-note');
      n.el.style.removeProperty('transform');
      if (n.tabIndex === null) n.el.removeAttribute('tabindex');
      else n.el.setAttribute('tabindex', n.tabIndex);
    }
    notes.clear();
  };

  const layout = () => {
    frame = 0;
    if (destroyed) return;
    col.hidden = !wide || s.root.dataset.mode !== 'reading';
    if (col.hidden) {
      restore();
      return;
    }
    // Keeping the rendered nodes inside the host preserves delegated links and unique anchor IDs.
    for (const [key, n] of notes) if (!s.host.contains(n.marker)) {
      ro.unobserve(n.el);
      n.el.remove();
      notes.delete(key);
    }
    if (col.parentElement !== s.host || col.nextSibling) s.host.appendChild(col);
    const page = s.page.getBoundingClientRect();
    const host = s.host.getBoundingClientRect();
    const gutter = pxToken(s.page, '--margin-gutter', 48);
    const x = host.right - page.left + gutter;
    s.page.style.setProperty('--skin-margin-x', `${x}px`);
    col.style.transform = `translateX(${x}px)`;
    col.style.width = `${pxToken(s.page, '--margin-col', 228)}px`;
    const props = s.page.querySelector<HTMLElement>(':scope > .md-reading-properties');
    const floor = props ? props.getBoundingClientRect().bottom - page.top + gutter / 2 : 0;
    const wants: { note: ReadingNote; want: number }[] = [];
    const items = new Map([...s.host.querySelectorAll<HTMLElement>('.md-footnotes .md-footnote[id]')]
      .filter((el) => el.closest('.md-rendered') === s.host).map((el) => [el.id, el]));
    const seen = new Set<string>();
    for (const sup of s.host.querySelectorAll<HTMLElement>('.md-footnote-ref[data-footnote]')) {
      if (sup.closest('.md-footnotes, .skin-margin-col') || sup.closest('.md-rendered') !== s.host) continue;
      const num = sup.dataset.footnote!;
      if (seen.has(num)) continue;
      seen.add(num);
      let n = notes.get(num);
      if (!n) {
        const el = items.get(`fn-${num}`);
        if (!el) continue;
        const marker = document.createComment('Margin footnote');
        el.before(marker);
        const number = document.createElement('span');
        number.className = 'skin-margin-num';
        number.textContent = num;
        n = { el, marker, number, tabIndex: el.getAttribute('tabindex'), top: NaN };
        el.prepend(number);
        el.classList.add('skin-margin-note');
        el.tabIndex = 0;
        col.appendChild(el);
        ro.observe(el);
        notes.set(num, n);
      }
      wants.push({ note: n, want: sup.getBoundingClientRect().top - page.top });
    }
    const tops = stackNotes(wants.map((w) => ({ want: w.want, height: w.note.el.offsetHeight })), floor, pxToken(s.page, '--margin-note-gap', 12));
    wants.forEach(({ note: n }, i) => {
      if (n.top === tops[i]) return;
      n.top = tops[i];
      n.el.style.transform = `translateY(${tops[i]}px)`;
    });
  };
  const schedule = () => {
    if (!destroyed && !frame) frame = requestAnimationFrame(layout);
  };
  const unwatch = watchWide(s.root, (w) => {
    wide = w;
    schedule();
  });
  // Long notes render their sections lazily while scrolling, and images change heights as they load.
  const mo = new MutationObserver(schedule);
  mo.observe(s.host, { childList: true, subtree: true });
  const ro = new ResizeObserver(schedule);
  ro.observe(s.host);
  return {
    rendered: schedule,
    dispose: () => {
      destroyed = true;
      cancelAnimationFrame(frame);
      unwatch();
      mo.disconnect();
      ro.disconnect();
      restore();
      col.remove();
      s.page.style.removeProperty('--skin-margin-x');
    },
  };
}

/** margin: notes. Footnotes and properties move into a column beside the text when the pane is wide enough. */
export function install(app: App): () => void {
  const offEditor = registerEditorExtension(app, () => marginLayer);
  const offReading = registerReadingExtension(app, readingMargin);
  return () => {
    offEditor();
    offReading();
  };
}
