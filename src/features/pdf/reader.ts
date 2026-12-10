import type { PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask } from 'pdfjs-dist';
import { isSafeExternalUrl } from '@/core/urls';
import type { TextContent } from 'pdfjs-dist/types/src/display/api';
import { pdfjs } from './engine';
import { buildPageText, type PageText } from './anchor';
import { rectsForRange, type GeoItem } from './geometry';
import type { Rect } from './sidecar';

/** PDF points to CSS pixels at 100%: PDF.js and browsers agree on 72 and 96 dpi. */
export const CSS_UNITS = 96 / 72;
const GAP = 14;
const PAD = 20;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 6;
/** Canvas pixels kept for pages that left the screen, about 100 MB of bitmaps. */
const CACHE_PIXELS = 26_000_000;
/** Largest canvas one page gets; beyond this a zoomed page renders at lower density. */
export const MAX_CANVAS_PIXELS = 16_000_000;
/** Longest canvas side. Browsers refuse larger canvases (Safari's limit is the strictest). */
export const MAX_CANVAS_SIDE = 8192;

/** `scale` lowered until a `w` by `h` box (at scale 1) fits both canvas limits. */
export function capScale(w: number, h: number, scale: number): number {
  if (!(w > 0 && h > 0)) return scale;
  return Math.min(scale, MAX_CANVAS_SIDE / w, MAX_CANVAS_SIDE / h, Math.sqrt(MAX_CANVAS_PIXELS / (w * h)));
}
const MAX_RENDERS = 2;

export type FitMode = 'width' | 'page' | null;
export type ScrollMode = 'continuous' | 'single';

export interface PageTextData {
  text: PageText;
  items: GeoItem[];
}

export interface PageInfo {
  /** Size at zoom 1 in CSS pixels, after rotation. */
  w: number;
  h: number;
  /** Viewport at zoom 1 (CSS pixels per point = CSS_UNITS) for coordinate conversion. */
  vp: PageViewport | null;
}

interface PageView {
  index: number;
  el: HTMLDivElement;
  canvas: HTMLCanvasElement | null;
  /** Zoom and tone the canvas was drawn at. */
  drawnKey: string;
  task: RenderTask | null;
  textLayer: InstanceType<typeof pdfjs.TextLayer> | null;
  textEl: HTMLDivElement;
  marks: HTMLDivElement;
  links: HTMLDivElement;
  find: HTMLDivElement;
  textReady: boolean;
  linksReady: boolean;
  pixels: number;
}

export interface ReaderHooks {
  /** A page's text layer and overlays exist; draw annotations and find marks. */
  onPageReady(index: number): void;
  onPageChange(page: number): void;
  onZoomChange(): void;
  onLink(link: { url?: string; dest?: unknown }): void;
  onScroll(): void;
}

export interface Tone {
  key: string;
  colors?: { background: string; foreground: string };
}

/**
 * Lays out and draws a PDF in a scroll container. Only pages near the viewport exist in the DOM;
 * renders are queued nearest-first, at most two at a time, and cancelled when their page scrolls
 * away. Canvases of pages that left the screen stay cached up to a pixel budget, keyed by zoom
 * and page tone, so scrolling back or returning to a zoom level shows them at once.
 */
export class PdfReader {
  readonly numPages: number;
  readonly info: PageInfo[] = [];
  zoom = 1;
  fit: FitMode = 'width';
  rotation = 0;
  mode: ScrollMode = 'continuous';
  tone: Tone = { key: 'original' };
  current = 0;
  private tops: number[] = [];
  private lefts: number[] = [];
  private total = 0;
  private views = new Map<number, PageView>();
  /** Pages off screen whose canvas is still kept, oldest first. */
  private cached: number[] = [];
  private pageProxies = new Map<number, Promise<PDFPageProxy>>();
  private contents = new Map<number, Promise<TextContent>>();
  private texts = new Map<number, Promise<PageTextData>>();
  private textValues = new Map<number, PageTextData>();
  private linkData = new Map<number, Promise<unknown[]>>();
  private rendering = 0;
  private frame = 0;
  private rerenderTimer: ReturnType<typeof setTimeout> | undefined;
  private resizeObs: ResizeObserver;
  private destroyed = false;
  readonly spacer: HTMLDivElement;

  constructor(
    readonly doc: PDFDocumentProxy,
    readonly scroller: HTMLElement,
    private hooks: ReaderHooks,
  ) {
    this.numPages = doc.numPages;
    this.spacer = document.createElement('div');
    this.spacer.className = 'pdf-pages';
    scroller.append(this.spacer);
    scroller.addEventListener('scroll', this.onScroll, { passive: true });
    this.resizeObs = new ResizeObserver(() => {
      // The observer's first call can land before `init` has measured page 1.
      if (!this.info.length || this.destroyed) return;
      if (this.fit) this.applyFit();
      else this.schedule();
    });
    this.resizeObs.observe(scroller);
  }

  /** Reads page 1's size and assumes it for every page until the real sizes arrive in the background. */
  async init(): Promise<void> {
    const first = await this.page(0);
    const vp = first.getViewport({ scale: CSS_UNITS, rotation: (first.rotate + this.rotation) % 360 });
    for (let i = 0; i < this.numPages; i++) this.info.push({ w: vp.width, h: vp.height, vp: i === 0 ? vp : null });
    this.layout();
    void this.loadSizes();
  }

  private async loadSizes(): Promise<void> {
    // In slices, so a 1,000-page file does not hold the worker or the layout for long.
    for (let i = 1; i < this.numPages && !this.destroyed; i += 50) {
      const batch: Promise<void>[] = [];
      for (let j = i; j < Math.min(this.numPages, i + 50); j++) batch.push(this.measure(j));
      await Promise.all(batch);
      this.relayoutKeepingPosition();
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  private async measure(i: number): Promise<void> {
    const p = await this.page(i);
    const vp = p.getViewport({ scale: CSS_UNITS, rotation: (p.rotate + this.rotation) % 360 });
    this.info[i] = { w: vp.width, h: vp.height, vp };
  }

  page(i: number): Promise<PDFPageProxy> {
    let p = this.pageProxies.get(i);
    if (!p) {
      p = this.doc.getPage(i + 1);
      this.pageProxies.set(i, p);
    }
    return p;
  }

  private content(i: number): Promise<TextContent> {
    let c = this.contents.get(i);
    if (!c) {
      c = this.page(i).then((p) => p.getTextContent());
      this.contents.set(i, c);
    }
    return c;
  }

  /** The page's text in Tessera's addressing, cached for the life of the reader. */
  text(i: number): Promise<PageTextData> {
    let t = this.texts.get(i);
    if (!t) {
      t = this.content(i).then((tc) => {
          const items = tc.items.filter((it): it is typeof it & GeoItem & { hasEOL: boolean } => 'str' in it);
          const data = { text: buildPageText(tc.items as { str?: string; hasEOL?: boolean }[]), items: items.map((it) => ({ str: it.str, transform: it.transform, width: it.width, height: it.height })) };
          this.textValues.set(i, data);
          return data;
        });
      this.texts.set(i, t);
    }
    return t;
  }

  textNow(i: number): PageTextData | undefined {
    return this.textValues.get(i);
  }

  viewport(i: number): PageViewport | null {
    return this.info[i]?.vp ?? null;
  }

  async ensureViewport(i: number): Promise<PageViewport> {
    if (!this.info[i]?.vp) await this.measure(i);
    return this.info[i].vp!;
  }

  // Layout

  /** CSS pixels per zoom-1 pixel. */
  get scale(): number {
    return this.zoom;
  }

  private visiblePages(): number[] {
    return this.mode === 'single' ? [this.current] : Array.from({ length: this.numPages }, (_, i) => i);
  }

  private layout(): void {
    const width = this.scroller.clientWidth;
    const pages = this.visiblePages();
    let y = PAD;
    let maxW = 0;
    this.tops = new Array(this.numPages).fill(-1e9);
    this.lefts = new Array(this.numPages).fill(0);
    for (const i of pages) {
      const w = this.info[i].w * this.zoom;
      this.tops[i] = y;
      this.lefts[i] = Math.max(PAD, (width - w) / 2);
      y += this.info[i].h * this.zoom + GAP;
      maxW = Math.max(maxW, w);
    }
    this.total = y - GAP + PAD;
    this.spacer.style.height = `${this.total}px`;
    this.spacer.style.width = `${Math.max(width, maxW + PAD * 2)}px`;
    for (const v of this.views.values()) this.place(v);
    this.schedule();
  }

  private place(v: PageView): void {
    const i = v.index;
    const s = v.el.style;
    s.top = `${this.tops[i]}px`;
    s.left = `${this.lefts[i]}px`;
    s.width = `${this.info[i].w * this.zoom}px`;
    s.height = `${this.info[i].h * this.zoom}px`;
    s.setProperty('--total-scale-factor', String(this.zoom * CSS_UNITS));
    s.display = this.tops[i] < -1e8 ? 'none' : '';
  }

  pageTop(i: number): number {
    return this.tops[i];
  }

  pageLeft(i: number): number {
    return this.lefts[i];
  }

  pageAt(y: number): number {
    if (this.mode === 'single') return this.current;
    let lo = 0;
    let hi = this.numPages - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.tops[mid] <= y) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** The point at the top of the viewport as (page, fraction down the page), to restore after a relayout. */
  private anchor(): { page: number; frac: number; x: number } {
    const top = this.scroller.scrollTop;
    const i = this.pageAt(top + 1);
    const h = this.info[i].h * this.zoom;
    return { page: i, frac: h ? (top - this.tops[i]) / h : 0, x: this.scroller.scrollLeft };
  }

  private restoreAnchor(a: { page: number; frac: number }): void {
    this.scroller.scrollTop = this.tops[a.page] + a.frac * this.info[a.page].h * this.zoom;
  }

  private relayoutKeepingPosition(): void {
    if (!this.info.length) return;
    const a = this.anchor();
    this.layout();
    this.restoreAnchor(a);
  }

  // Zoom, fit and rotation

  fitZoom(mode: 'width' | 'page'): number {
    const i = this.current;
    const availW = Math.max(100, this.scroller.clientWidth - PAD * 2);
    const availH = Math.max(100, this.scroller.clientHeight - PAD * 2);
    const w = this.info[i]?.w ?? 600;
    const h = this.info[i]?.h ?? 800;
    // Fit width caps at a comfortable reading size on very wide panes.
    return mode === 'width' ? Math.min(availW / w, 1.6) : Math.min(availW / w, availH / h);
  }

  applyFit(): void {
    if (!this.fit) return;
    this.setZoom(this.fitZoom(this.fit), undefined, this.fit);
  }

  /** Sets the zoom keeping the document point under `at` (client coordinates) still. */
  setZoom(z: number, at?: { x: number; y: number }, fit: FitMode = null): void {
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    this.fit = fit;
    if (Math.abs(next - this.zoom) < 1e-4) {
      this.hooks.onZoomChange();
      return;
    }
    const box = this.scroller.getBoundingClientRect();
    const px = at ? at.x - box.left : this.scroller.clientWidth / 2;
    const py = at ? at.y - box.top : 0;
    const docX = this.scroller.scrollLeft + px;
    const docY = this.scroller.scrollTop + py;
    const i = this.pageAt(docY);
    const fy = (docY - this.tops[i]) / (this.info[i].h * this.zoom);
    const fx = (docX - this.lefts[i]) / (this.info[i].w * this.zoom);
    this.zoom = next;
    this.layout();
    this.scroller.scrollTop = this.tops[i] + fy * this.info[i].h * this.zoom - py;
    this.scroller.scrollLeft = this.lefts[i] + fx * this.info[i].w * this.zoom - px;
    clearTimeout(this.rerenderTimer);
    // Pages stretch at once; sharp bitmaps follow when the zoom settles.
    this.rerenderTimer = setTimeout(() => this.schedule(), 140);
    this.hooks.onZoomChange();
  }

  async rotate(delta: number): Promise<void> {
    const a = this.anchor();
    this.rotation = (((this.rotation + delta) % 360) + 360) % 360;
    for (let i = 0; i < this.numPages; i++) if (this.info[i].vp || i === 0) await this.measure(i);
    // Unmeasured pages take page 1's rotated size until measured.
    for (let i = 0; i < this.numPages; i++) if (!this.info[i].vp) this.info[i] = { w: this.info[0].w, h: this.info[0].h, vp: null };
    for (const v of [...this.views.values()]) this.drop(v.index, true);
    this.layout();
    if (this.fit) this.applyFit();
    this.restoreAnchor(a);
    this.hooks.onZoomChange();
  }

  setMode(mode: ScrollMode): void {
    if (mode === this.mode) return;
    const page = this.current;
    this.mode = mode;
    this.layout();
    this.goTo(page);
  }

  setTone(tone: Tone): void {
    if (tone.key === this.tone.key) return;
    this.tone = tone;
    this.scroller.dataset.tone = tone.key;
    this.schedule();
  }

  // Navigation

  /** Scrolls to page `i`; `y` and `x` are zoom-1 CSS pixels from the page's top left corner. */
  goTo(i: number, opts: { y?: number; x?: number; center?: boolean } = {}): void {
    i = Math.max(0, Math.min(this.numPages - 1, i));
    if (this.mode === 'single' && i !== this.current) {
      this.current = i;
      this.layout();
      this.hooks.onPageChange(i);
    }
    let top = this.tops[i] - PAD / 2;
    if (opts.y !== undefined) top = this.tops[i] + opts.y * this.zoom - (opts.center ? this.scroller.clientHeight / 2 : 48);
    this.scroller.scrollTop = Math.max(0, top);
    if (opts.x !== undefined) this.scroller.scrollLeft = Math.max(0, this.lefts[i] + opts.x * this.zoom - this.scroller.clientWidth / 2);
    this.update();
  }

  /** Scrolls a rectangle in PDF space into view, centered. */
  async reveal(i: number, rect: Rect): Promise<void> {
    const vp = await this.ensureViewport(i);
    const [x1, y1, x2, y2] = vpRect(vp, rect);
    this.goTo(i, { y: (Math.min(y1, y2) + Math.max(y1, y2)) / 2, x: (Math.min(x1, x2) + Math.max(x1, x2)) / 2, center: true });
  }

  next(delta: number): void {
    this.goTo(this.current + delta);
  }

  scrollState(): { page: number; offset: number } {
    const a = this.anchor();
    return { page: a.page + 1, offset: Math.round(a.frac * 1000) / 1000 };
  }

  restoreScroll(page: number, offset: number): void {
    const i = Math.max(0, Math.min(this.numPages - 1, page - 1));
    if (this.mode === 'single') {
      this.current = i;
      this.layout();
    }
    this.restoreAnchor({ page: i, frac: offset });
    this.update();
  }

  // Rendering

  private onScroll = (): void => {
    this.schedule();
    this.hooks.onScroll();
  };

  schedule(): void {
    if (this.frame || this.destroyed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.update();
    });
  }

  /** The page that fills most of the viewport; the earlier page wins a tie. */
  private mostVisible(top: number, h: number): number {
    let best = this.pageAt(top);
    let bestShown = -Infinity;
    for (let i = best, last = this.pageAt(top + h); i <= last; i++) {
      const shown = Math.min(top + h, this.tops[i] + this.info[i].h * this.zoom) - Math.max(top, this.tops[i]);
      if (shown > bestShown) {
        best = i;
        bestShown = shown;
      }
    }
    return best;
  }

  /** Pages within one screen above and below the viewport. */
  private window(): { first: number; last: number; keepFirst: number; keepLast: number } {
    if (this.mode === 'single') return { first: this.current, last: this.current, keepFirst: this.current, keepLast: this.current };
    const top = this.scroller.scrollTop;
    const h = this.scroller.clientHeight || 800;
    const first = this.pageAt(top - h * 0.5);
    const last = this.pageAt(top + h * 1.5);
    return { first, last, keepFirst: Math.max(0, first - 2), keepLast: Math.min(this.numPages - 1, last + 2) };
  }

  update(): void {
    if (this.destroyed || !this.tops.length) return;
    const top = this.scroller.scrollTop;
    const h = this.scroller.clientHeight || 800;
    const cur = this.mode === 'single' ? this.current : this.mostVisible(top, h);
    if (cur !== this.current) {
      this.current = cur;
      this.hooks.onPageChange(cur);
    }
    const w = this.window();
    for (const v of [...this.views.values()]) {
      if (v.index < w.keepFirst || v.index > w.keepLast) this.drop(v.index);
      else if (v.task && (v.index < w.first || v.index > w.last)) {
        // Off screen mid-render: its turn comes again if it returns.
        v.task.cancel();
      }
    }
    for (let i = w.first; i <= w.last; i++) this.ensureView(i);
    this.pump();
  }

  private ensureView(i: number): PageView {
    let v = this.views.get(i);
    if (v) {
      if (!v.el.isConnected) {
        this.spacer.append(v.el);
        this.cached = this.cached.filter((c) => c !== i);
      }
      return v;
    }
    const el = document.createElement('div');
    el.className = 'pdf-page';
    el.dataset.page = String(i + 1);
    const marks = document.createElement('div');
    marks.className = 'pdf-marks';
    const find = document.createElement('div');
    find.className = 'pdf-find-marks';
    const textEl = document.createElement('div');
    textEl.className = 'textLayer';
    const links = document.createElement('div');
    links.className = 'pdf-links';
    el.append(find, marks, textEl, links);
    v = { index: i, el, canvas: null, drawnKey: '', task: null, textLayer: null, textEl, marks, links, find, textReady: false, linksReady: false, pixels: 0 };
    this.views.set(i, v);
    this.place(v);
    this.spacer.append(el);
    return v;
  }

  /** Removes a page from the DOM. Its canvas stays cached unless `release` or the budget says otherwise. */
  private drop(i: number, release = false): void {
    const v = this.views.get(i);
    if (!v) return;
    v.task?.cancel();
    v.el.remove();
    if (release || !v.canvas) return this.release(i);
    if (!this.cached.includes(i)) this.cached.push(i);
    let pixels = 0;
    for (const c of this.cached) pixels += this.views.get(c)?.pixels ?? 0;
    while (pixels > CACHE_PIXELS && this.cached.length) {
      const old = this.cached.shift()!;
      pixels -= this.views.get(old)?.pixels ?? 0;
      this.release(old);
    }
  }

  private release(i: number): void {
    const v = this.views.get(i);
    if (!v) return;
    v.task?.cancel();
    v.textLayer?.cancel();
    if (v.canvas) {
      // Zero-size canvases let the browser free the bitmap at once.
      v.canvas.width = 0;
      v.canvas.height = 0;
    }
    v.el.remove();
    this.views.delete(i);
    this.cached = this.cached.filter((c) => c !== i);
  }

  private drawKey(): string {
    return `${this.zoom.toFixed(4)}:${this.rotation}:${this.tone.key}`;
  }

  /** Starts renders for visible pages that need one, nearest to the viewport center first. */
  private pump(): void {
    if (this.rendering >= MAX_RENDERS) return;
    const w = this.window();
    const key = this.drawKey();
    const center = this.current;
    const order: number[] = [];
    for (let i = w.first; i <= w.last; i++) order.push(i);
    order.sort((a, b) => Math.abs(a - center) - Math.abs(b - center));
    for (const i of order) {
      if (this.rendering >= MAX_RENDERS) return;
      const v = this.views.get(i);
      if (!v || v.task) continue;
      if (v.drawnKey !== key) void this.render(v, key);
      else if (!v.textReady) void this.renderText(v);
    }
  }

  private async render(v: PageView, key: string): Promise<void> {
    this.rendering++;
    try {
      const page = await this.page(v.index);
      if (this.destroyed || !this.views.has(v.index)) return;
      const dpr = window.devicePixelRatio || 1;
      const base = page.getViewport({ scale: this.zoom * CSS_UNITS, rotation: (page.rotate + this.rotation) % 360 });
      const density = capScale(base.width, base.height, dpr);
      const vp = page.getViewport({ scale: this.zoom * CSS_UNITS * density, rotation: (page.rotate + this.rotation) % 360 });
      const canvas = document.createElement('canvas');
      canvas.className = 'pdf-canvas';
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      const task = page.render({ canvas, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE, ...(this.tone.colors ? { pageColors: this.tone.colors } : {}) });
      v.task = task;
      await task.promise;
      v.task = null;
      if (this.destroyed || this.views.get(v.index) !== v) {
        canvas.width = canvas.height = 0;
        return;
      }
      // Swap after drawing, so the stretched old bitmap shows until the sharp one is ready.
      if (v.canvas) {
        v.canvas.replaceWith(canvas);
        v.canvas.width = v.canvas.height = 0;
      } else v.el.prepend(canvas);
      v.canvas = canvas;
      v.pixels = canvas.width * canvas.height;
      v.drawnKey = key;
      v.el.classList.add('is-drawn');
      if (!v.textReady) await this.renderText(v);
      else if (v.textLayer) v.textLayer.update({ viewport: page.getViewport({ scale: this.zoom * CSS_UNITS, rotation: (page.rotate + this.rotation) % 360 }) });
    } catch (err) {
      v.task = null;
      if ((err as { name?: string })?.name !== 'RenderingCancelledException') console.warn('PDF page render failed', err);
    } finally {
      this.rendering--;
      if (!this.destroyed) this.schedule();
    }
  }

  private async renderText(v: PageView): Promise<void> {
    if (v.textReady || v.textLayer) return;
    const page = await this.page(v.index);
    const tc = await this.content(v.index);
    await this.text(v.index);
    if (this.destroyed || this.views.get(v.index) !== v) return;
    const vp = page.getViewport({ scale: this.zoom * CSS_UNITS, rotation: (page.rotate + this.rotation) % 360 });
    const layer = new pdfjs.TextLayer({ textContentSource: tc, container: v.textEl, viewport: vp });
    v.textLayer = layer;
    try {
      await layer.render();
    } catch {
      return;
    }
    layer.textDivs.forEach((d, n) => (d.dataset.i = String(n)));
    v.textReady = true;
    await this.renderLinks(v);
    this.hooks.onPageReady(v.index);
  }

  private async renderLinks(v: PageView): Promise<void> {
    if (v.linksReady) return;
    v.linksReady = true;
    const annots = (await this.annotations(v.index)) as { subtype?: string; rect?: number[]; url?: string; dest?: unknown; unsafeUrl?: string }[];
    const vp = await this.ensureViewport(v.index);
    for (const a of annots) {
      if (a.subtype !== 'Link' || !a.rect || (!a.url && !a.dest)) continue;
      const link = document.createElement('a');
      link.className = 'pdf-link';
      const [l, t, w, h] = pct(vp, a.rect as Rect);
      Object.assign(link.style, { left: `${l}%`, top: `${t}%`, width: `${w}%`, height: `${h}%` });
      // Only an address Tessera would open goes in href, so a middle click or a drag cannot
      // carry any other scheme past the click handler.
      if (a.url && isSafeExternalUrl(a.url)) {
        link.href = a.url;
        link.rel = 'noopener noreferrer';
      } else link.href = '#';
      if (a.url) link.title = a.url;
      link.addEventListener('click', (e) => {
        e.preventDefault();
        this.hooks.onLink(a.url ? { url: a.url } : { dest: a.dest });
      });
      v.links.append(link);
    }
  }

  annotations(i: number): Promise<unknown[]> {
    let p = this.linkData.get(i);
    if (!p) {
      p = this.page(i).then((pg) => pg.getAnnotations({ intent: 'display' })).catch(() => []);
      this.linkData.set(i, p);
    }
    return p;
  }

  /** Resolves an internal destination to a page index and an optional y in PDF points. */
  async resolveDest(dest: unknown): Promise<{ page: number; top?: number } | null> {
    try {
      const explicit = typeof dest === 'string' ? await this.doc.getDestination(dest) : (dest as unknown[]);
      if (!Array.isArray(explicit) || !explicit.length) return null;
      const ref = explicit[0];
      const index = typeof ref === 'object' && ref ? await this.doc.getPageIndex(ref as { num: number; gen: number }) : Number(ref);
      if (!Number.isInteger(index)) return null;
      const name = (explicit[1] as { name?: string })?.name;
      const top = name === 'XYZ' ? (explicit[3] as number | null) : name === 'FitH' || name === 'FitBH' ? (explicit[2] as number | null) : null;
      return { page: index, top: typeof top === 'number' ? top : undefined };
    } catch {
      return null;
    }
  }

  // Pages on screen, for overlays

  pageEl(i: number): HTMLDivElement | null {
    const v = this.views.get(i);
    return v && v.el.isConnected ? v.el : null;
  }

  layers(i: number): { marks: HTMLDivElement; find: HTMLDivElement; text: HTMLDivElement; ready: boolean } | null {
    const v = this.views.get(i);
    return v ? { marks: v.marks, find: v.find, text: v.textEl, ready: v.textReady } : null;
  }

  readyPages(): number[] {
    return [...this.views.values()].filter((v) => v.textReady).map((v) => v.index);
  }

  /** Converts a client point to PDF points on page `i`. */
  toPdf(i: number, clientX: number, clientY: number): [number, number] | null {
    const el = this.pageEl(i);
    const vp = this.viewport(i);
    if (!el || !vp) return null;
    const box = el.getBoundingClientRect();
    const [x, y] = vp.convertToPdfPoint((clientX - box.left) / this.zoom, (clientY - box.top) / this.zoom);
    return [x, y];
  }

  /** Rectangles in PDF space for a text range of page `i`. */
  async rangeRects(i: number, start: number, end: number): Promise<Rect[]> {
    const t = await this.text(i);
    return rectsForRange(t.items, t.text, start, end);
  }

  destroy(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    clearTimeout(this.rerenderTimer);
    this.resizeObs.disconnect();
    this.scroller.removeEventListener('scroll', this.onScroll);
    for (const i of [...this.views.keys()]) this.release(i);
    this.spacer.remove();
  }
}

/** A PDF rectangle as `[left, top, width, height]` percentages of the page box. */
export function pct(vp: PageViewport, r: Rect): [number, number, number, number] {
  const [a, b, c, d] = vpRect(vp, r);
  const x1 = Math.min(a, c);
  const y1 = Math.min(b, d);
  return [(x1 / vp.width) * 100, (y1 / vp.height) * 100, (Math.abs(c - a) / vp.width) * 100, (Math.abs(d - b) / vp.height) * 100];
}

/** A PDF rectangle in viewport pixels, `[x1, y1, x2, y2]` with any orientation. */
export function vpRect(vp: PageViewport, r: Rect): [number, number, number, number] {
  const [a, b] = vp.convertToViewportPoint(r[0], r[1]) as [number, number];
  const [c, d] = vp.convertToViewportPoint(r[2], r[3]) as [number, number];
  return [a, b, c, d];
}
