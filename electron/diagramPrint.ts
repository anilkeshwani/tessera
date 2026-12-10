import { app, BrowserWindow, session } from 'electron';
import { useExpansionTooLarge } from '../src/features/diagrams/printDocument';

/**
 * Vector PDF for diagrams. The renderer builds one HTML document from the engine's SVG pages and
 * this module prints it with Chromium's PDF writer, so text stays text and links stay links.
 *
 * The document is diagram content, so it is treated as untrusted: it loads in a window that is
 * never shown, has no preload and no script, runs in its own in-memory session whose every request
 * except the document itself is cancelled, and is destroyed after one print.
 */

const SCHEME = 'tessera-print';
const PARTITION = 'tessera-diagram-print';
/** UTF-8 bytes; larger than any diagram the editor opens (its reader caps files at 4 MiB of text) with images inlined. */
const MAX_HTML = 64 * 1024 * 1024;
/** A document that takes longer than this to load and print is abandoned and its window destroyed. */
const DEADLINE_MS = 30_000;
/** Tests of the unpackaged app shorten the deadline to see it fire in a real window without the wait. */
const deadlineMs = () => {
  const test = Number(process.env.TESSERA_TEST_PRINT_DEADLINE_MS);
  return !app.isPackaged && test > 0 ? test : DEADLINE_MS;
};

export interface DiagramPdfOptions {
  /** Paper size in inches; the document's `@page` rule matches it. */
  width: number;
  height: number;
  background: boolean;
}

let configured = false;
let nextJob = 0;
let running = false;
const jobs = new Map<string, string>();

function printSession(): Electron.Session {
  const ses = session.fromPartition(PARTITION, { cache: false });
  if (configured) return ses;
  configured = true;
  ses.protocol.handle(SCHEME, (req) => {
    const html = jobs.get(new URL(req.url).hostname);
    return html === undefined
      ? new Response('', { status: 404 })
      : new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'" } });
  });
  // Only the document itself loads; images and fonts are inlined as data URLs.
  ses.webRequest.onBeforeRequest((details, cb) => cb({ cancel: !details.url.startsWith(`${SCHEME}://`) && !details.url.startsWith('data:') }));
  ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  return ses;
}

const num = (v: unknown, min: number, max: number, what: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new TypeError(`${what} is out of range`);
  return v;
};

export async function printDiagramPdf(html: unknown, opts: unknown): Promise<Uint8Array> {
  if (typeof html !== 'string' || Buffer.byteLength(html, 'utf8') > MAX_HTML) throw new TypeError('The print document is missing or too large.');
  const o = (opts ?? {}) as Record<string, unknown>;
  const width = num(o.width, 1, 200, 'Paper width');
  const height = num(o.height, 1, 200, 'Paper height');
  // The renderer checks pages before it builds the document; this is the backstop for the
  // nested <use> markup that keeps Chromium's layout busy without end.
  if (useExpansionTooLarge(html)) throw new TypeError('The print document repeats shapes too many times.');
  if (running) throw new Error('A print job is already running.');
  running = true;
  const id = `job${++nextJob}`;
  let win: BrowserWindow | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    jobs.set(id, html);
    const w = (win = new BrowserWindow({
      show: false,
      width: 1024,
      height: 768,
      webPreferences: {
        session: printSession(),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: false,
        webSecurity: true,
        images: true,
        spellcheck: false,
        backgroundThrottling: false,
      },
    }));
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('The print job took too long and was stopped.')), deadlineMs());
    });
    const print = async () => {
      w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      w.webContents.on('will-navigate', (e) => e.preventDefault());
      w.webContents.on('will-redirect', (e) => e.preventDefault());
      await w.loadURL(`${SCHEME}://${id}/`);
      // Inlined fonts decode after the load event; one frame later every label has its face.
      await new Promise((r) => setTimeout(r, 120));
      return w.webContents.printToPDF({
        preferCSSPageSize: true,
        pageSize: { width, height },
        printBackground: o.background === true,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        generateTaggedPDF: true,
      });
    };
    return new Uint8Array(await Promise.race([print(), deadline]));
  } finally {
    clearTimeout(timer);
    jobs.delete(id);
    if (win && !win.isDestroyed()) win.destroy();
    running = false;
  }
}
