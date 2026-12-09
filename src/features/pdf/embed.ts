import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { App } from '@/core/app';
import { basename } from '@/core/path';
import { describeError, openPdf } from './engine';
import { unionRect } from './geometry';
import { formatPdfSubpath, parsePdfSubpath, type PdfTarget } from './links';
import { vpRect } from './reader';
import { parseSidecar, type PdfAnnotation, type Rect } from './sidecar';
import { findSidecar } from './store';
import './pdf.css';

interface CachedDoc {
  key: string;
  doc: Promise<PDFDocumentProxy>;
  users: number;
  docs: Map<string, CachedDoc>;
  timer?: ReturnType<typeof setTimeout>;
}

// Several embeds of one PDF in a note share one parsed document; it closes a while after the last goes.
const openDocs = new WeakMap<App, Map<string, CachedDoc>>();

function acquire(app: App, path: string): CachedDoc {
  let docs = openDocs.get(app);
  if (!docs) openDocs.set(app, (docs = new Map()));
  const mtime = app.vault.get(path)?.stat.mtime ?? 0;
  const key = `${path}:${mtime}`;
  let c = docs.get(key);
  if (!c) {
    c = { key, doc: app.vault.readBinary(path).then(openPdf), users: 0, docs };
    docs.set(key, c);
  }
  clearTimeout(c.timer);
  c.users++;
  return c;
}

function releaseDoc(c: CachedDoc): void {
  if (--c.users > 0) return;
  c.timer = setTimeout(() => {
    if (c.users > 0) return;
    c.docs.delete(c.key);
    void c.doc.then((d) => d.loadingTask.destroy()).catch(() => {});
  }, 30_000);
}

async function annotationFor(app: App, pdfPath: string, id: string): Promise<PdfAnnotation | null> {
  const side = findSidecar(app, pdfPath);
  if (!app.vault.exists(side)) return null;
  return parseSidecar(await app.vault.read(side)).annotations.find((a) => a.id === id) ?? null;
}

const PAD = 6;

/**
 * Renders `![[file.pdf#page=3]]` as that page, `#rect=…` as a crop of the area, and
 * `#annotation=…` as the annotated area or passage with its note. Draws when scrolled into view.
 */
export function renderPdfEmbed(app: App, host: HTMLElement, path: string, subpath: string, opts: { static?: boolean; sourcePath?: string } = {}): () => void {
  const target = parsePdfSubpath(subpath);
  const doc = host.ownerDocument;
  const figure = doc.createElement('figure');
  figure.className = 'pdf-embed';
  figure.setAttribute('role', 'link');
  const caption = doc.createElement('figcaption');
  caption.className = 'pdf-embed-caption';
  const frame = doc.createElement('div');
  frame.className = 'pdf-embed-frame';
  figure.append(frame, caption);
  host.replaceChildren(figure);
  if (target.height) frame.style.maxHeight = `${target.height}px`;
  let disposed = false;
  let cached: CachedDoc | null = null;
  let canvas: HTMLCanvasElement | null = null;

  const open = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const link = `${path}${formatPdfSubpath({ page: target.page, annotation: target.annotation, chars: target.chars, rect: target.rect })}`;
    void app.workspace.openLink(link, opts.sourcePath ?? '', { target: e.metaKey || e.ctrlKey ? 'tab' : 'current' });
  };
  if (!opts.static) figure.addEventListener('click', open);

  const draw = async () => {
    cached = acquire(app, path);
    try {
      const pdf = await cached.doc;
      if (disposed) return;
      let t: PdfTarget = target;
      let ann: PdfAnnotation | null = null;
      if (target.annotation) {
        ann = await annotationFor(app, path, target.annotation);
        if (ann) t = { page: ann.page, rect: unionRect(ann.rects) ?? undefined };
      }
      const pageNo = Math.max(1, Math.min(pdf.numPages, t.page ?? 1));
      const page = await pdf.getPage(pageNo);
      const width = Math.max(200, Math.min(900, host.clientWidth || 600));
      const dpr = window.devicePixelRatio || 1;
      const base = page.getViewport({ scale: 1 });
      const crop: Rect | null = t.rect ?? null;
      const cropBox = crop ? vpRect(base, crop) : null;
      const cw = cropBox ? Math.abs(cropBox[2] - cropBox[0]) + PAD * 2 : base.width;
      const scale = (width / cw) * dpr;
      const vp = page.getViewport({ scale });
      const full = doc.createElement('canvas');
      full.width = Math.floor(vp.width);
      full.height = Math.floor(vp.height);
      await page.render({ canvas: full, viewport: vp }).promise;
      if (disposed) return void (full.width = full.height = 0);
      if (cropBox) {
        const [x1, y1, x2, y2] = vpRect(vp, crop!);
        const sx = Math.max(0, Math.min(x1, x2) - PAD * (scale / 1));
        const sy = Math.max(0, Math.min(y1, y2) - PAD * (scale / 1));
        const sw = Math.min(full.width - sx, Math.abs(x2 - x1) + PAD * 2 * scale);
        const sh = Math.min(full.height - sy, Math.abs(y2 - y1) + PAD * 2 * scale);
        const out = doc.createElement('canvas');
        out.width = Math.max(1, Math.floor(sw));
        out.height = Math.max(1, Math.floor(sh));
        out.getContext('2d')!.drawImage(full, sx, sy, sw, sh, 0, 0, out.width, out.height);
        full.width = full.height = 0;
        canvas = out;
      } else canvas = full;
      canvas.style.maxWidth = `${width}px`;
      frame.replaceChildren(canvas);
      const name = basename(path);
      const label = ann ? `${name}, page ${pageNo}` : `${name}, page ${pageNo} of ${pdf.numPages}`;
      caption.replaceChildren(Object.assign(doc.createElement('span'), { textContent: label }));
      if (ann && (ann.quote || ann.note)) {
        const q = doc.createElement('blockquote');
        q.className = `pdf-embed-quote c-${ann.color}`;
        q.textContent = ann.note.trim() || ann.quote?.exact.replace(/\s+/g, ' ') || '';
        figure.insertBefore(q, caption);
      }
      figure.setAttribute('aria-label', label);
    } catch (err) {
      if (disposed) return;
      frame.replaceChildren(Object.assign(doc.createElement('div'), { className: 'pdf-embed-error', textContent: describeError(err).message }));
    }
  };

  let io: IntersectionObserver | null = null;
  if (typeof IntersectionObserver === 'function') {
    io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io?.disconnect();
      io = null;
      void draw();
    }, { rootMargin: '400px 0px' });
    io.observe(host);
  } else void draw();

  return () => {
    disposed = true;
    io?.disconnect();
    figure.removeEventListener('click', open);
    if (canvas) canvas.width = canvas.height = 0;
    if (cached) releaseDoc(cached);
  };
}
