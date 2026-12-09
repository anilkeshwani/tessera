import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';

declare const __PDFJS_DIR__: string;

/**
 * Where the build copies the PDF.js worker, character maps, standard fonts and image decoders
 * (see `pdfjsAssets` in vite.config.ts). The folder name carries the version, so a cached copy
 * never outlives an upgrade. Kept out of a string literal so Vite does not try to resolve it.
 */
const base = (): string => (import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : new URL(__PDFJS_DIR__ + '/', import.meta.url).href);

let workerReady = false;
function ensureWorker(): void {
  if (workerReady) return;
  const dir = base();
  pdfjs.GlobalWorkerOptions.workerSrc = import.meta.env.DEV ? dir + 'build/pdf.worker.min.mjs' : dir + 'pdf.worker.min.mjs';
  workerReady = true;
}

let sharedWorker: pdfjs.PDFWorker | null = null;
/** One worker for every open PDF and the text indexer. */
export function worker(): pdfjs.PDFWorker {
  ensureWorker();
  sharedWorker ??= new pdfjs.PDFWorker();
  return sharedWorker;
}

/** A worker of its own, for background work that must never delay the pages being read. */
export function newWorker(): pdfjs.PDFWorker {
  ensureWorker();
  return new pdfjs.PDFWorker();
}

export type PdfErrorKind = 'encrypted' | 'damaged' | 'empty' | 'unknown';

export class PdfOpenError extends Error {
  constructor(readonly kind: PdfErrorKind, message: string) {
    super(message);
  }
}

export function describeError(err: unknown): PdfOpenError {
  if (err instanceof PdfOpenError) return err;
  const name = (err as { name?: string })?.name ?? '';
  const msg = String((err as Error)?.message ?? err);
  if (name === 'PasswordException') return new PdfOpenError('encrypted', 'This PDF is protected with a password. Tessera cannot open encrypted PDFs.');
  if (name === 'InvalidPDFException') return new PdfOpenError('damaged', 'This file is damaged or is not a PDF.');
  if (/empty|zero/i.test(msg)) return new PdfOpenError('empty', 'This PDF file is empty.');
  return new PdfOpenError('unknown', `This PDF could not be opened: ${msg}`);
}

/**
 * Opens PDF bytes in the shared worker. PDF.js transfers the buffer it is given to the worker,
 * so it gets a copy: a vault backend may hand out the array it stores. Scripting stays off: the PDF.js sandbox is never loaded, and nothing is fetched
 * by URL except the bundled support files.
 */
export async function openPdf(bytes: Uint8Array, opts: { worker?: pdfjs.PDFWorker } = {}): Promise<PDFDocumentProxy> {
  if (!bytes.byteLength) throw new PdfOpenError('empty', 'This PDF file is empty.');
  const dir = base();
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    worker: opts.worker ?? worker(),
    cMapUrl: dir + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: dir + 'standard_fonts/',
    wasmUrl: dir + 'wasm/',
    iccUrl: dir + 'iccs/',
    useWorkerFetch: true,
    enableXfa: false,
    verbosity: 0,
  });
  // Without an `onPassword` handler an encrypted file rejects with a PasswordException.
  try {
    return await task.promise;
  } catch (err) {
    throw describeError(err);
  }
}

export { pdfjs };
