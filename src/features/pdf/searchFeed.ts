import { createStore, del, entries, get, set, type UseStore } from 'idb-keyval';
import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';
import { buildPageText } from './anchor';
import { openPdf } from './engine';

/** Off by default: extraction costs about a second of worker time per hundred pages. */
export const SEARCH_KEY = 'pdf';
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_TEXT_CHARS = 500_000;
const MAX_CACHED = 2000;

interface PdfSettings {
  indexText?: boolean;
}

export const searchEnabled = (app: App): boolean => !!app.settings.data<PdfSettings>(SEARCH_KEY, {}).indexText;

export function setSearchEnabled(app: App, on: boolean): void {
  app.settings.setData(SEARCH_KEY, { ...app.settings.data<PdfSettings>(SEARCH_KEY, {}), indexText: on });
}

/** One line per page, so a search match's line number is its page and `openSearchSelect` can find it. */
export function pageLine(text: string): string {
  return text.replace(/-\n(?=\p{L})/gu, '').replace(/\s+/g, ' ').trim();
}

/** Page lines joined by newlines, cut at `MAX_TEXT_CHARS` on a page boundary. */
export async function extractSearchText(bytes: Uint8Array): Promise<{ text: string; pages: number; truncated: boolean }> {
  const doc = await openPdf(bytes);
  try {
    const lines: string[] = [];
    let total = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      page.cleanup();
      const line = pageLine(buildPageText(tc.items as { str?: string; hasEOL?: boolean }[]).text);
      if (total + line.length > MAX_TEXT_CHARS) return { text: lines.join('\n'), pages: doc.numPages, truncated: true };
      lines.push(line);
      total += line.length + 1;
    }
    return { text: lines.join('\n'), pages: doc.numPages, truncated: false };
  } finally {
    void doc.loadingTask.destroy();
  }
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

interface PathRecord {
  mtime: number;
  size: number;
  hash: string;
}

interface TextRecord {
  text: string;
  used: number;
}

type Listener = (items: { path: string; text: string }[]) => void;

/**
 * Feeds PDF text into the vault search index through the metadata cache's indexed-text channel,
 * the same path note text takes, so ranking and the query engine are untouched. Text is cached in
 * IndexedDB by content hash; unchanged files are not read again.
 */
export class PdfSearchFeed {
  private store: UseStore;
  private queue: VaultEntry[] = [];
  private running = false;
  private disposed = false;
  private offs: (() => void)[] = [];
  readonly stats = { extracted: 0, cached: 0, skipped: 0, ms: 0, pages: 0 };

  constructor(private app: App) {
    this.store = createStore(`tessera-pdf-text:${app.vault.cacheName}`, 'text');
    const isPdf = (e: VaultEntry) => !e.isFolder && e.path.toLowerCase().endsWith('.pdf');
    this.offs.push(
      app.vault.on('create', (e) => isPdf(e) && this.enqueue([e])),
      app.vault.on('modify', (e) => isPdf(e) && this.enqueue([e])),
      app.vault.on('loaded', () => this.enqueueAll()),
    );
    this.enqueueAll();
  }

  private listeners(): Set<Listener> | null {
    // The cache's own channel for note text; the search engine subscribes to it at startup.
    return (this.app.metadata as unknown as { textListeners?: Set<Listener> }).textListeners ?? null;
  }

  private emit(path: string, text: string): void {
    for (const fn of this.listeners() ?? []) fn([{ path, text }]);
  }

  enqueueAll(): void {
    this.enqueue(this.app.vault.files().filter((f) => f.path.toLowerCase().endsWith('.pdf')));
  }

  private enqueue(entries: VaultEntry[]): void {
    for (const e of entries) if (!this.queue.some((q) => q.path === e.path)) this.queue.push(e);
    if (!this.running) void this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    try {
      while (this.queue.length && !this.disposed) {
        const e = this.queue.shift()!;
        // Yield between files so a large vault never holds the main thread.
        await new Promise((r) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(r, { timeout: 500 }) : setTimeout(r, 16)));
        await this.index(e).catch(() => this.stats.skipped++);
      }
    } finally {
      this.running = false;
    }
  }

  private async index(e: VaultEntry): Promise<void> {
    const entry = this.app.vault.get(e.path) ?? e;
    if (entry.stat.size > MAX_FILE_BYTES) return void this.stats.skipped++;
    const known = await get<PathRecord>(`path:${entry.path}`, this.store);
    if (known && known.mtime === entry.stat.mtime && known.size === entry.stat.size) {
      const hit = await get<TextRecord>(`hash:${known.hash}`, this.store);
      if (hit) {
        this.stats.cached++;
        return this.emit(entry.path, hit.text);
      }
    }
    const bytes = await this.app.vault.readBinary(entry.path);
    const hash = await sha256(bytes);
    let hit = await get<TextRecord>(`hash:${hash}`, this.store);
    if (!hit) {
      const t0 = performance.now();
      const out = await extractSearchText(bytes);
      this.stats.ms += performance.now() - t0;
      this.stats.pages += out.pages;
      this.stats.extracted++;
      hit = { text: out.text, used: Date.now() };
      await set(`hash:${hash}`, hit, this.store);
      void this.prune();
    } else this.stats.cached++;
    await set(`path:${entry.path}`, { mtime: entry.stat.mtime, size: entry.stat.size, hash } satisfies PathRecord, this.store);
    if (!this.disposed) this.emit(entry.path, hit.text);
  }

  private async prune(): Promise<void> {
    const all = (await entries<string, TextRecord | PathRecord>(this.store)).filter(([k]) => k.startsWith('hash:')) as [string, TextRecord][];
    if (all.length <= MAX_CACHED) return;
    all.sort((a, b) => a[1].used - b[1].used);
    for (const [k] of all.slice(0, all.length - MAX_CACHED)) await del(k, this.store);
  }

  /** Stops indexing. With `clear`, also empties the PDF text from the search index. */
  dispose(clear = false): void {
    this.disposed = true;
    this.offs.forEach((o) => o());
    if (clear) for (const f of this.app.vault.files()) if (f.path.toLowerCase().endsWith('.pdf')) this.emit(f.path, '');
  }
}
