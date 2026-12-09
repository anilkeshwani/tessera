import { createStore, del, get, set, type UseStore } from 'idb-keyval';
import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';
import { buildPageText } from './anchor';
import { newWorker, openPdf } from './engine';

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

export interface ExtractLimits {
  /** Longest wait for one page's text before the file is cut short there. */
  pageMs?: number;
  /** Longest time for one file before its text is cut short. */
  fileMs?: number;
}

const timeout = <T>(p: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> =>
  Promise.race([p, new Promise<typeof TIMED_OUT>((r) => setTimeout(() => r(TIMED_OUT), ms))]);
const TIMED_OUT = Symbol('timed out');

/**
 * Page lines joined by newlines, cut at `MAX_TEXT_CHARS` on a page boundary, or where a page or
 * the whole file runs over its time limit. Runs on a worker of its own, so reading a PDF in a tab
 * never waits behind the indexer.
 */
export async function extractSearchText(bytes: Uint8Array, limits: ExtractLimits = {}): Promise<{ text: string; pages: number; truncated: boolean }> {
  const { pageMs = 3000, fileMs = 30_000 } = limits;
  const w = newWorker();
  try {
    const doc = await openPdf(bytes, { worker: w });
    const lines: string[] = [];
    let total = 0;
    const end = performance.now() + fileMs;
    for (let i = 1; i <= doc.numPages; i++) {
      const left = Math.min(pageMs, end - performance.now());
      const tc = left > 0 ? await timeout(doc.getPage(i).then(async (page) => {
        const c = await page.getTextContent();
        page.cleanup();
        return c;
      }), left) : TIMED_OUT;
      if (tc === TIMED_OUT) return { text: lines.join('\n'), pages: doc.numPages, truncated: true };
      const line = pageLine(buildPageText(tc.items as { str?: string; hasEOL?: boolean }[]).text);
      if (total + line.length > MAX_TEXT_CHARS) return { text: lines.join('\n'), pages: doc.numPages, truncated: true };
      lines.push(line);
      total += line.length + 1;
      // Let the page being read in a tab render between pages.
      await new Promise((r) => setTimeout(r, 0));
    }
    return { text: lines.join('\n'), pages: doc.numPages, truncated: false };
  } finally {
    w.destroy();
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

/** `failed` marks a file that could not be read (encrypted, damaged), so it is not parsed again. */
interface TextRecord {
  text: string;
  failed?: boolean;
}

/** The little key-value interface the feed needs; IndexedDB in the app, a map in tests. */
export interface FeedStore {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
}

function idbStore(name: string): FeedStore {
  const s: UseStore = createStore(name, 'text');
  return { get: (k) => get(k, s), set: (k, v) => set(k, v, s), del: (k) => del(k, s) };
}

type Listener = (items: { path: string; text: string }[]) => void;

export interface FeedOptions {
  store?: FeedStore;
  extract?: (bytes: Uint8Array) => Promise<{ text: string; pages: number; truncated: boolean }>;
  maxCached?: number;
}

/**
 * Feeds PDF text into the vault search index through the metadata cache's indexed-text channel,
 * the same path note text takes, so ranking and the query engine are untouched. Text is cached by
 * content hash; unchanged files are not read again. The cache keeps the most recently used texts,
 * tracked in one small `lru` record so pruning never loads the texts themselves.
 */
export class PdfSearchFeed {
  private store: FeedStore;
  private extract: NonNullable<FeedOptions['extract']>;
  private maxCached: number;
  private queue: VaultEntry[] = [];
  private running = false;
  private disposed = false;
  private offs: (() => void)[] = [];
  private lru: Record<string, number> | null = null;
  private lruTimer: ReturnType<typeof setTimeout> | undefined;
  readonly stats = { extracted: 0, cached: 0, failed: 0, skipped: 0, ms: 0, pages: 0 };
  /** Resolves when the queue is empty; for tests. */
  idle: Promise<void> = Promise.resolve();

  constructor(private app: App, opts: FeedOptions = {}) {
    this.store = opts.store ?? idbStore(`tessera-pdf-text:${app.vault.cacheName}`);
    this.extract = opts.extract ?? ((b) => extractSearchText(b));
    this.maxCached = opts.maxCached ?? MAX_CACHED;
    const isPdf = (e: VaultEntry) => !e.isFolder && e.path.toLowerCase().endsWith('.pdf');
    this.offs.push(
      app.vault.on('create', (e) => isPdf(e) && this.enqueue([e])),
      app.vault.on('modify', (e) => isPdf(e) && this.enqueue([e])),
      app.vault.on('delete', (e) => void (isPdf(e) && this.store.del(`path:${e.path}`))),
      app.vault.on('rename', (e, old) => {
        if (!old.toLowerCase().endsWith('.pdf')) return;
        void (async () => {
          const rec = await this.store.get<PathRecord>(`path:${old}`);
          await this.store.del(`path:${old}`);
          if (rec && isPdf(e)) await this.store.set(`path:${e.path}`, rec);
        })();
      }),
      app.vault.on('loaded', () => this.enqueueAll()),
    );
    this.enqueueAll();
  }

  private listeners(): Set<Listener> | null {
    // MetadataCache exposes `subscribeIndexedText` to listen to this channel but no way to add
    // to it; the cache keeps its listeners in this public field, which the search engine joins.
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
    if (!this.running) this.idle = this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    try {
      while (this.queue.length && !this.disposed) {
        const e = this.queue.shift()!;
        // Yield between files so a large vault never holds the main thread.
        await new Promise((r) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(r, { timeout: 500 }) : setTimeout(r, 0)));
        await this.index(e).catch(() => this.stats.skipped++);
      }
      await this.saveLru();
    } finally {
      this.running = false;
    }
  }

  private async touch(hash: string): Promise<void> {
    this.lru ??= (await this.store.get<Record<string, number>>('lru')) ?? {};
    this.lru[hash] = Date.now();
    clearTimeout(this.lruTimer);
    this.lruTimer = setTimeout(() => void this.saveLru(), 1000);
  }

  private async saveLru(): Promise<void> {
    clearTimeout(this.lruTimer);
    if (this.lru) await this.store.set('lru', this.lru);
  }

  private async index(e: VaultEntry): Promise<void> {
    const entry = this.app.vault.get(e.path) ?? e;
    if (entry.stat.size > MAX_FILE_BYTES) return void this.stats.skipped++;
    const known = await this.store.get<PathRecord>(`path:${entry.path}`);
    if (known && known.mtime === entry.stat.mtime && known.size === entry.stat.size) {
      const hit = await this.store.get<TextRecord>(`hash:${known.hash}`);
      if (hit) {
        this.stats.cached++;
        await this.touch(known.hash);
        if (!hit.failed) this.emit(entry.path, hit.text);
        return;
      }
    }
    const bytes = await this.app.vault.readBinary(entry.path);
    const hash = await sha256(bytes);
    let hit = await this.store.get<TextRecord>(`hash:${hash}`);
    if (!hit) {
      const t0 = performance.now();
      try {
        const out = await this.extract(bytes);
        this.stats.pages += out.pages;
        this.stats.extracted++;
        hit = { text: out.text };
      } catch {
        // Encrypted or damaged: remembered, so later startups skip it until the file changes.
        this.stats.failed++;
        hit = { text: '', failed: true };
      }
      this.stats.ms += performance.now() - t0;
      await this.store.set(`hash:${hash}`, hit);
    } else this.stats.cached++;
    await this.touch(hash);
    await this.store.set(`path:${entry.path}`, { mtime: entry.stat.mtime, size: entry.stat.size, hash } satisfies PathRecord);
    await this.prune();
    if (!this.disposed && !hit.failed) this.emit(entry.path, hit.text);
  }

  /** Drops the least recently used texts beyond the limit. Reads only the `lru` record. */
  private async prune(): Promise<void> {
    const lru = this.lru;
    if (!lru) return;
    const hashes = Object.keys(lru);
    if (hashes.length <= this.maxCached) return;
    hashes.sort((a, b) => lru[a] - lru[b]);
    for (const h of hashes.slice(0, hashes.length - this.maxCached)) {
      delete lru[h];
      await this.store.del(`hash:${h}`);
    }
    await this.saveLru();
  }

  /** Stops indexing. With `clear`, also empties the PDF text from the search index. */
  dispose(clear = false): void {
    this.disposed = true;
    this.offs.forEach((o) => o());
    void this.saveLru();
    if (clear) for (const f of this.app.vault.files()) if (f.path.toLowerCase().endsWith('.pdf')) this.emit(f.path, '');
  }
}
