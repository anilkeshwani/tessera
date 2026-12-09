import { batch, createSignal, type Accessor } from 'solid-js';
import { pageLine } from './searchFeed';
import type { App } from '@/core/app';
import { basename, stem } from '@/core/path';
import type { Leaf } from '@/ui/api';
import { findAll, foldText, locateQuote, mergeLineRects, nearbyPages, quoteAt, type Folded } from './anchor';
import { rectContains, rectsForRange, unionRect } from './geometry';
import { parsePdfSubpath, pdfWikilink, type PdfTarget } from './links';
import { pct, PdfReader, type FitMode, type ScrollMode, type Tone } from './reader';
import { newAnnotationId, type AnnotationColor, type AnnotationType, type PdfAnnotation, type Rect, quoteLine } from './sidecar';
import { AnnotationStore } from './store';
import type { PDFDocumentProxy } from 'pdfjs-dist';

export interface FindMatch {
  page: number;
  start: number;
  end: number;
}

export interface PendingSelection {
  page: number;
  start: number;
  end: number;
  rects: Rect[];
  text: string;
}

export interface Popover {
  kind: 'selection' | 'annotation';
  /** Client coordinates of the anchor's bottom center and its top. */
  x: number;
  y: number;
  top: number;
  id?: string;
}

/** Read-only annotations found inside the PDF file itself. */
export interface EmbeddedAnnotation {
  key: string;
  page: number;
  subtype: string;
  contents: string;
  author: string;
  color: string | null;
  rect: Rect | null;
}

const COLOR_KEY = 'tessera:pdf-color';
const TONE_KEY = 'tessera:pdf-tone';
const POS_KEY = 'tessera:pdf-positions:';
const MAX_POSITIONS = 300;

const readLocal = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
};
const writeLocal = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // Storage full or blocked: the preference just is not remembered.
  }
};

/** Shortest path that names the file unambiguously in a wikilink. */
export function linkPath(app: App, path: string): string {
  const name = basename(path).toLowerCase();
  let n = 0;
  for (const f of app.vault.files()) if (f.name.toLowerCase() === name && ++n > 1) return path;
  return basename(path);
}

/** One open PDF tab: the reader, its annotations and the reading state the UI shows. */
interface Position {
  page: number;
  offset: number;
}

export class PdfController {
  reader!: PdfReader;
  store: AnnotationStore;
  doc!: PDFDocumentProxy;
  readonly page: Accessor<number>;
  readonly setPage: (n: number) => void;
  readonly zoomTick: Accessor<number>;
  private setZoomTick: (n: number) => void;
  readonly tool: Accessor<'select' | 'area'>;
  readonly setTool: (t: 'select' | 'area') => void;
  readonly color: Accessor<AnnotationColor>;
  private setColorSignal: (c: AnnotationColor) => void;
  readonly toneMode: Accessor<'auto' | 'original' | 'dark'>;
  private setToneMode: (t: 'auto' | 'original' | 'dark') => void;
  readonly selected: Accessor<string | null>;
  readonly setSelected: (id: string | null) => void;
  readonly popover: Accessor<Popover | null>;
  readonly setPopover: (p: Popover | null) => void;
  readonly pending: Accessor<PendingSelection | null>;
  readonly setPending: (p: PendingSelection | null) => void;
  readonly matches: Accessor<FindMatch[]>;
  private setMatches: (m: FindMatch[]) => void;
  readonly matchIndex: Accessor<number>;
  readonly setMatchIndex: (n: number) => void;
  readonly findProgress: Accessor<number>;
  private setFindProgress: (n: number) => void;
  readonly embedded: Accessor<EmbeddedAnnotation[]>;
  private setEmbedded: (e: EmbeddedAnnotation[]) => void;
  readonly reanchored: Accessor<number>;
  /** Annotations whose quote was not found in the new version of the file; they keep their old boxes. */
  readonly unplaced: Accessor<number>;
  private setUnplaced!: (n: number) => void;
  private setReanchored: (n: number) => void;
  findQuery = '';
  findCase = false;
  private findRun = 0;
  private flash: { page: number; rects: Rect[]; until: number } | null = null;
  private folded = new Map<number, Folded>();
  private reanchorPending = false;
  private reanchorDone = new Set<string>();

  constructor(
    readonly app: App,
    readonly leaf: Leaf,
    readonly path: string,
  ) {
    [this.page, this.setPage] = createSignal(1);
    [this.zoomTick, this.setZoomTick] = createSignal(0);
    [this.tool, this.setTool] = createSignal<'select' | 'area'>('select');
    [this.color, this.setColorSignal] = createSignal<AnnotationColor>(readLocal(COLOR_KEY, 'yellow'));
    [this.toneMode, this.setToneMode] = createSignal<'auto' | 'original' | 'dark'>(readLocal(TONE_KEY, 'auto'));
    [this.selected, this.setSelected] = createSignal<string | null>(null);
    [this.popover, this.setPopover] = createSignal<Popover | null>(null);
    [this.pending, this.setPending] = createSignal<PendingSelection | null>(null);
    [this.matches, this.setMatches] = createSignal<FindMatch[]>([]);
    [this.matchIndex, this.setMatchIndex] = createSignal(-1);
    [this.findProgress, this.setFindProgress] = createSignal(1);
    [this.embedded, this.setEmbedded] = createSignal<EmbeddedAnnotation[]>([]);
    [this.reanchored, this.setReanchored] = createSignal(0);
    [this.unplaced, this.setUnplaced] = createSignal(0);
    this.store = new AnnotationStore(app, path, (msg) => app.ui.notice(msg, { kind: 'error' }), (msg) => app.ui.notice(msg));
  }

  attach(doc: PDFDocumentProxy, scroller: HTMLElement): PdfReader {
    this.doc = doc;
    this.reader = new PdfReader(doc, scroller, {
      onPageReady: (i) => {
        this.drawMarks(i);
        this.drawFind(i);
        void this.reanchorPage(i);
      },
      onPageChange: (i) => this.setPage(i + 1),
      onZoomChange: () => this.setZoomTick(this.zoomTick() + 1),
      onLink: (l) => void this.followPdfLink(l),
      onScroll: () => this.savePositionSoon(),
    });
    return this.reader;
  }

  setColor(c: AnnotationColor): void {
    this.setColorSignal(c);
    writeLocal(COLOR_KEY, c);
  }

  // Tone

  isDarkTheme(): boolean {
    return document.documentElement.classList.contains('theme-dark') || document.body.classList.contains('theme-dark');
  }

  pagesDark(): boolean {
    const m = this.toneMode();
    return m === 'dark' || (m === 'auto' && this.isDarkTheme());
  }

  toggleTone(): void {
    const next = this.pagesDark() ? 'original' : 'dark';
    // Back to following the theme when the choice matches what the theme would pick.
    const mode = (next === 'dark') === this.isDarkTheme() ? 'auto' : next;
    this.setToneMode(mode);
    writeLocal(TONE_KEY, mode);
    this.applyTone();
  }

  /** Page colors from the active skin: paper becomes the reading surface and ink the text color. */
  applyTone(): void {
    if (!this.reader) return;
    if (!this.pagesDark()) return this.reader.setTone({ key: 'original' });
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--text-normal);background-color:var(--bg-primary)';
    this.reader.scroller.append(probe);
    const cs = getComputedStyle(probe);
    const tone: Tone = { key: `dark:${cs.color}:${cs.backgroundColor}`, colors: { foreground: cs.color, background: cs.backgroundColor } };
    probe.remove();
    this.reader.setTone(tone);
  }

  // Position

  private posTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPatched: Position | null = null;

  private savePositionSoon(): void {
    clearTimeout(this.posTimer);
    this.posTimer = setTimeout(() => this.savePosition(), 250);
  }

  savePosition(): void {
    if (!this.reader) return;
    const s = this.reader.scrollState();
    this.lastPatched = s;
    this.leaf.patchState({ page: s.page, offset: s.offset, zoom: this.reader.fit ?? Math.round(this.reader.zoom * 1000) / 1000, rotation: this.reader.rotation, scroll: this.reader.mode });
    const key = POS_KEY + this.app.vault.cacheName;
    const all = readLocal<Record<string, unknown>>(key, {});
    delete all[this.path];
    all[this.path] = { page: s.page, offset: s.offset, zoom: this.reader.fit ?? this.reader.zoom, rotation: this.reader.rotation, scroll: this.reader.mode };
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_POSITIONS))) delete all[k];
    writeLocal(key, all);
  }

  remembered(): { page?: number; offset?: number; zoom?: number | FitMode; rotation?: number; scroll?: ScrollMode } {
    const st = (this.leaf.viewState().state ?? {}) as Record<string, unknown>;
    if (typeof st.page === 'number') return st as never;
    return (readLocal<Record<string, unknown>>(POS_KEY + this.app.vault.cacheName, {})[this.path] ?? {}) as never;
  }

  /** True when the view state's page differs from what this tab last wrote (back, forward, a link). */
  isForeignPosition(st: Record<string, unknown>): boolean {
    if (typeof st.page !== 'number') return false;
    const l = this.lastPatched;
    return !l || l.page !== st.page || Math.abs(l.offset - ((st.offset as number) ?? 0)) > 0.002;
  }

  // Links

  /** Opens a target from a link: a page, a passage, an area or an annotation. */
  async openTarget(t: PdfTarget): Promise<void> {
    const r = this.reader;
    if (t.annotation) {
      await this.store.loaded;
      const a = this.store.get(t.annotation);
      if (a) return this.revealAnnotation(a.id, true);
    }
    const page = (t.page ?? 1) - 1;
    if (t.chars) {
      const rects = await r.rangeRects(page, t.chars[0], t.chars[1]);
      if (rects.length) {
        this.flashRects(page, rects);
        return r.reveal(page, unionRect(rects)!);
      }
    }
    if (t.rect) {
      this.flashRects(page, [t.rect]);
      return r.reveal(page, t.rect);
    }
    r.goTo(page);
  }

  private async followPdfLink(l: { url?: string; dest?: unknown }): Promise<void> {
    if (l.url) {
      if (!openWebLink(l.url)) this.app.ui.notice('Tessera only opens web and mail links from a PDF.');
      return;
    }
    const d = await this.reader.resolveDest(l.dest);
    if (!d) return;
    this.navigate(d.page, d.top);
  }

  /** Jumps within the document as a history step, so the tab's back button returns here. */
  /** Jumps to a page and records where the reader was, for back and forward within the document. */
  navigate(page: number, topPt?: number): void {
    let offset = 0;
    const vp = this.reader.viewport(page);
    if (topPt !== undefined && vp) offset = Math.max(0, Math.min(1, (vp.convertToViewportPoint(0, topPt)[1] as number) / vp.height));
    this.pushJump();
    this.jumpTo({ page: page + 1, offset });
  }

  // The leaf's own history only records file changes, so jumps inside one PDF keep a stack here.
  readonly jumps = createSignal<{ back: Position[]; forward: Position[] }>({ back: [], forward: [] });

  private pushJump(): void {
    const [get, set] = this.jumps;
    set({ back: [...get().back, this.reader.scrollState()].slice(-100), forward: [] });
  }

  private jumpTo(p: Position): void {
    this.lastPatched = p;
    this.leaf.patchState({ page: p.page, offset: p.offset, subpath: undefined, select: undefined });
    this.reader.restoreScroll(p.page, p.offset);
  }

  canJump(dir: -1 | 1): boolean {
    const j = this.jumps[0]();
    return (dir < 0 ? j.back : j.forward).length > 0;
  }

  jump(dir: -1 | 1): void {
    const [get, set] = this.jumps;
    const j = get();
    const from = dir < 0 ? j.back : j.forward;
    if (!from.length) return;
    const target = from[from.length - 1];
    const here = this.reader.scrollState();
    set(dir < 0 ? { back: j.back.slice(0, -1), forward: [...j.forward, here] } : { back: [...j.back, here], forward: j.forward.slice(0, -1) });
    this.jumpTo(target);
  }

  linkTo(t: PdfTarget, alias?: string): string {
    return pdfWikilink(linkPath(this.app, this.path), t, { alias });
  }

  // Annotations

  annotationsOn(page: number): PdfAnnotation[] {
    return this.store.annotations().filter((a) => a.page === page + 1);
  }

  drawAllMarks(): void {
    if (!this.reader) return;
    for (const i of this.reader.readyPages()) this.drawMarks(i);
  }

  drawMarks(i: number): void {
    const layers = this.reader.layers(i);
    const vp = this.reader.viewport(i);
    if (!layers || !vp) return;
    const frag = document.createDocumentFragment();
    const sel = this.selected();
    for (const a of this.annotationsOn(i)) {
      a.rects.forEach((r, n) => {
        const d = document.createElement('div');
        d.className = `pdf-mark is-${a.type} c-${a.color}`;
        if (a.id === sel) d.classList.add('is-selected');
        if (n === a.rects.length - 1 && a.note.trim()) d.classList.add('has-note');
        d.dataset.id = a.id;
        const [l, t, w, h] = pct(vp, r);
        d.style.cssText = `left:${l}%;top:${t}%;width:${w}%;height:${h}%`;
        frag.append(d);
      });
    }
    const f = this.flash;
    if (f && f.page === i && f.until > Date.now()) {
      for (const r of f.rects) {
        const d = document.createElement('div');
        d.className = 'pdf-mark is-flash';
        const [l, t, w, h] = pct(vp, r);
        d.style.cssText = `left:${l}%;top:${t}%;width:${w}%;height:${h}%`;
        frag.append(d);
      }
    }
    layers.marks.replaceChildren(frag);
  }

  flashRects(page: number, rects: Rect[]): void {
    this.flash = { page, rects, until: Date.now() + 1600 };
    this.drawMarks(page);
    setTimeout(() => {
      if (this.flash?.page === page) {
        this.flash = null;
        if (this.reader) this.drawMarks(page);
      }
    }, 1700);
  }

  /** The annotation under a client point, smallest first so a note inside an area wins. */
  hitTest(page: number, x: number, y: number): PdfAnnotation | null {
    const pt = this.reader.toPdf(page, x, y);
    if (!pt) return null;
    const hits = this.annotationsOn(page).filter((a) => a.rects.some((r) => rectContains(r, pt[0], pt[1], 1.5)));
    const area = (a: PdfAnnotation) => a.rects.reduce((n, r) => n + (r[2] - r[0]) * (r[3] - r[1]), 0);
    return hits.sort((a, b) => area(a) - area(b))[0] ?? null;
  }

  /** Client box of an annotation on screen, for placing its popover. */
  clientBox(a: { page: number; rects: Rect[] }): DOMRect | null {
    const el = this.reader.pageEl(a.page - 1);
    const vp = this.reader.viewport(a.page - 1);
    const u = unionRect(a.rects);
    if (!el || !vp || !u) return null;
    const box = el.getBoundingClientRect();
    const [l, t, w, h] = pct(vp, u);
    return new DOMRect(box.left + (l / 100) * box.width, box.top + (t / 100) * box.height, (w / 100) * box.width, (h / 100) * box.height);
  }

  openAnnotationPopover(id: string): void {
    const a = this.store.get(id);
    const box = a && this.clientBox(a);
    this.setSelected(id);
    if (!box) return;
    this.setPopover({ kind: 'annotation', id, x: box.left + box.width / 2, y: box.bottom, top: box.top });
  }

  async revealAnnotation(id: string, popover = false): Promise<void> {
    const a = this.store.get(id);
    if (!a) return;
    this.setSelected(id);
    const u = unionRect(a.rects);
    if (u) await this.reader.reveal(a.page - 1, u);
    else this.reader.goTo(a.page - 1);
    this.drawAllMarks();
    if (popover) requestAnimationFrame(() => requestAnimationFrame(() => this.openAnnotationPopover(id)));
  }

  createFromSelection(type: AnnotationType, color = this.color(), note = ''): PdfAnnotation | null {
    const p = this.pending();
    if (!p) return null;
    const data = this.reader.textNow(p.page);
    const now = new Date().toISOString();
    const a: PdfAnnotation = {
      id: newAnnotationId(),
      type,
      color,
      page: p.page + 1,
      rects: p.rects,
      quote: data ? quoteAt(data.text.text, p.start, p.end) : { exact: p.text, prefix: '', suffix: '' },
      chars: [p.start, p.end],
      note,
      created: now,
      modified: now,
    };
    this.store.add(a);
    this.setColor(color);
    batch(() => {
      this.setPending(null);
      this.setPopover(null);
    });
    getSelection()?.removeAllRanges();
    this.setSelected(a.id);
    this.drawMarks(p.page);
    return a;
  }

  createArea(page: number, rect: Rect): PdfAnnotation {
    const now = new Date().toISOString();
    const a: PdfAnnotation = { id: newAnnotationId(), type: 'area', color: this.color(), page: page + 1, rects: [rect], note: '', created: now, modified: now };
    this.store.add(a);
    this.setSelected(a.id);
    this.drawMarks(page);
    return a;
  }

  /**
   * When the PDF's fingerprint differs from the one the annotations were made on, each annotation
   * with a quote is placed again by its text as its page renders.
   */
  /** Places every annotation again after the file changed, page by page. */
  async reanchorAll(): Promise<void> {
    const pages = [...new Set(this.store.annotations().map((a) => a.page - 1))].sort((a, b) => a - b);
    for (const i of pages) {
      if (!this.reanchorPending) return;
      await this.reanchorPage(i);
    }
  }

  startReanchor(): void {
    const fp = this.doc.fingerprints[0] ?? '';
    const known = this.store.sidecar().fingerprint;
    this.reanchorPending = !!known && !!fp && known !== fp;
    if (!this.reanchorPending) this.store.setFingerprint(fp);
  }

  private async reanchorPage(i: number): Promise<void> {
    if (!this.reanchorPending) return;
    await this.store.loaded;
    for (const a of this.annotationsOn(i)) {
      if (!a.quote || this.reanchorDone.has(a.id)) continue;
      this.reanchorDone.add(a.id);
      // A new version of the file can keep the text at the same offsets and still move it on the
      // page (a different page size or layout), so the rectangles are always measured again.
      let placed = false;
      for (const p of nearbyPages(a.page, this.reader.numPages)) {
        const data = await this.reader.text(p - 1);
        const hit = locateQuote(data.text.text, a.quote, p === a.page ? a.chars : undefined);
        if (!hit) continue;
        const rects = await this.reader.rangeRects(p - 1, hit.start, hit.end);
        if (!rects.length) continue;
        placed = true;
        const moved = p !== a.page || !a.chars || hit.start !== a.chars[0] || hit.end !== a.chars[1] || JSON.stringify(rects) !== JSON.stringify(a.rects);
        if (moved) {
          this.store.reanchor(a.id, { page: p, chars: [hit.start, hit.end], rects });
          this.setReanchored(this.reanchored() + 1);
        }
        break;
      }
      if (!placed) this.setUnplaced(this.unplaced() + 1);
    }
    if (this.store.annotations().every((a) => !a.quote || this.reanchorDone.has(a.id))) {
      this.reanchorPending = false;
      this.store.setFingerprint(this.doc.fingerprints[0] ?? '');
    }
    this.drawMarks(i);
  }

  async loadEmbedded(): Promise<void> {
    const T = (await import('./engine')).pdfjs.AnnotationType;
    const types = new Set([T.HIGHLIGHT, T.UNDERLINE, T.STRIKEOUT, T.SQUIGGLY, T.TEXT, T.FREETEXT, T.SQUARE, T.CIRCLE, T.INK, T.POLYGON, T.LINE, T.STAMP]);
    try {
      const list = (await this.doc.getAnnotationsByType(types, new Set())) as { id?: string; pageIndex?: number; subtype?: string; contentsObj?: { str?: string }; titleObj?: { str?: string }; color?: Uint8ClampedArray | number[] | null; rect?: number[] }[];
      this.setEmbedded(
        list.map((a, n) => ({
          key: a.id ?? String(n),
          page: (a.pageIndex ?? 0) + 1,
          subtype: a.subtype ?? 'Annotation',
          contents: a.contentsObj?.str ?? '',
          author: a.titleObj?.str ?? '',
          color: a.color && a.color.length >= 3 ? `rgb(${a.color[0]}, ${a.color[1]}, ${a.color[2]})` : null,
          rect: a.rect && a.rect.length === 4 ? ([Math.min(a.rect[0], a.rect[2]), Math.min(a.rect[1], a.rect[3]), Math.max(a.rect[0], a.rect[2]), Math.max(a.rect[1], a.rect[3])] as Rect) : null,
        })),
      );
    } catch {
      this.setEmbedded([]);
    }
  }

  // Find

  /** Searches every page in small steps, so a long file keeps scrolling while the count grows. */
  async find(query: string, opts: { matchCase?: boolean } = {}): Promise<void> {
    const run = ++this.findRun;
    this.findQuery = query;
    if (opts.matchCase !== undefined && opts.matchCase !== this.findCase) {
      this.findCase = opts.matchCase;
      this.folded.clear();
    }
    batch(() => {
      this.setMatches([]);
      this.setMatchIndex(-1);
    });
    if (!query.trim()) {
      this.setFindProgress(1);
      this.redrawFind();
      return;
    }
    const n = this.reader.numPages;
    const start = this.reader.current;
    const all: FindMatch[] = [];
    let first = true;
    let lastPaint = performance.now();
    for (let k = 0; k < n; k++) {
      const i = (start + k) % n;
      let f = this.folded.get(i);
      if (!f) {
        const data = await this.reader.text(i);
        if (run !== this.findRun) return;
        f = foldText(data.text.text, this.findCase);
        this.folded.set(i, f);
      }
      for (const [s, e] of findAll(f, query, { matchCase: this.findCase })) all.push({ page: i, start: s, end: e });
      if (performance.now() - lastPaint > 60 || k === n - 1) {
        lastPaint = performance.now();
        const sorted = [...all].sort((a, b) => a.page - b.page || a.start - b.start);
        batch(() => {
          this.setMatches(sorted);
          this.setFindProgress((k + 1) / n);
          if (first && sorted.length) {
            first = false;
            // The first hit at or after the current page.
            const at = sorted.findIndex((m) => m.page >= start);
            this.setMatchIndex(Math.max(0, at));
          }
        });
        if (this.matchIndex() >= 0 && !first && k < 3) void this.showMatch(this.matchIndex());
        this.redrawFind();
        await new Promise((r) => setTimeout(r, 0));
        if (run !== this.findRun) return;
      }
    }
    if (this.matchIndex() >= 0) void this.showMatch(this.matchIndex());
  }

  stepMatch(delta: number): void {
    const m = this.matches();
    if (!m.length) return;
    const next = (this.matchIndex() + delta + m.length) % m.length;
    this.setMatchIndex(next);
    void this.showMatch(next);
  }

  private async showMatch(n: number): Promise<void> {
    const m = this.matches()[n];
    if (!m) return;
    const rects = await this.reader.rangeRects(m.page, m.start, m.end);
    const u = unionRect(rects);
    if (u) await this.reader.reveal(m.page, u);
    else this.reader.goTo(m.page);
    this.redrawFind();
  }

  clearFind(): void {
    this.findRun++;
    this.findQuery = '';
    batch(() => {
      this.setMatches([]);
      this.setMatchIndex(-1);
    });
    this.redrawFind();
  }

  redrawFind(): void {
    if (!this.reader) return;
    for (const i of this.reader.readyPages()) this.drawFind(i);
  }

  drawFind(i: number): void {
    const layers = this.reader.layers(i);
    const vp = this.reader.viewport(i);
    const data = this.reader.textNow(i);
    if (!layers || !vp) return;
    const matches = this.matches();
    const cur = matches[this.matchIndex()];
    const frag = document.createDocumentFragment();
    if (data) {
      for (const m of matches) {
        if (m.page !== i) continue;
        const rects = mergeLineRects(rectsSync(this.reader, i, m.start, m.end));
        for (const r of rects) {
          const d = document.createElement('div');
          d.className = 'pdf-find-mark';
          if (m === cur) d.classList.add('is-current');
          const [l, t, w, h] = pct(vp, r);
          d.style.cssText = `left:${l}%;top:${t}%;width:${w}%;height:${h}%`;
          frag.append(d);
        }
      }
    }
    layers.find.replaceChildren(frag);
  }

  /** The text of a match with some context, for screen readers and the status line. */
  matchContext(m: FindMatch): string {
    const t = this.reader.textNow(m.page)?.text.text ?? '';
    return t.slice(Math.max(0, m.start - 30), m.end + 30).replace(/\s+/g, ' ');
  }

  // Extract

  /** Markdown with every annotation's quote and note, each linking back to its place in the PDF. */
  extractMarkdown(): string {
    const name = stem(this.path);
    const out: string[] = [`Highlights from ${this.linkTo({}, name)}`, ''];
    let page = 0;
    for (const a of this.store.annotations()) {
      if (a.page !== page) {
        page = a.page;
        out.push(`## Page ${page}`, '');
      }
      const back = this.linkTo({ page: a.page, annotation: a.id }, `p. ${a.page}`);
      if (a.type === 'area') out.push(pdfWikilink(linkPath(this.app, this.path), { page: a.page, rect: a.rects[0] }, { embed: true }), back, '');
      else out.push(quoteLine(a.quote?.exact ?? '', back), '');
      if (a.note.trim()) out.push(a.note.trim(), '');
    }
    return out.join('\n').trimEnd() + '\n';
  }

  async extractToNote(): Promise<void> {
    await this.store.loaded;
    if (!this.store.annotations().length) {
      this.app.ui.notice('This PDF has no annotations to extract yet.');
      return;
    }
    const folder = this.path.includes('/') ? this.path.slice(0, this.path.lastIndexOf('/')) : '';
    try {
      const entry = await this.app.files.createNote({ name: `${stem(this.path)} highlights`, folder, content: this.extractMarkdown(), sourcePath: this.path });
      await this.app.workspace.openFile(entry.path, { target: 'split-right' });
    } catch (err) {
      this.app.ui.notice(`Could not create the note: ${(err as Error).message}`, { kind: 'error' });
    }
  }

  /** Parses a link subpath that names this PDF. */
  static target(subpath: unknown): PdfTarget | null {
    return typeof subpath === 'string' && subpath ? parsePdfSubpath(subpath) : null;
  }

  /** Text and offsets of a search result in the vault search, which counts one line per page. */
  async openSearchSelect(select: { from: number; to: number }): Promise<void> {
    let offset = 0;
    for (let i = 0; i < this.reader.numPages; i++) {
      const data = await this.reader.text(i);
      const line = pageLine(data.text.text);
      if (select.from < offset + line.length + 1) {
        const q = line.slice(select.from - offset, select.to - offset);
        const hit = findAll(data.text.text, q)[0];
        if (hit) {
          const rects = await this.reader.rangeRects(i, hit[0], hit[1]);
          this.flashRects(i, rects);
          const u = unionRect(rects);
          if (u) return this.reader.reveal(i, u);
        }
        return this.reader.goTo(i);
      }
      offset += line.length + 1;
    }
  }

  dispose(): Promise<void> {
    clearTimeout(this.posTimer);
    this.findRun++;
    return this.store.dispose();
  }
}

/** A page's text on one line, as it enters the vault search index. */
/** Rectangles of a range on a page whose text is already loaded, for redraws inside a frame. */
function rectsSync(r: PdfReader, page: number, start: number, end: number): Rect[] {
  const data = r.textNow(page);
  return data ? rectsForRange(data.items, data.text, start, end) : [];
}

/**
 * The PDF subset of `openExternalUrl` in core/urls: http, https and mailto only. A copy, because
 * importing that module would split it out of the editor chunk into one more precached file.
 */
export function openWebLink(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:') return false;
  window.open(url.href, '_blank', 'noopener,noreferrer');
  return true;
}
