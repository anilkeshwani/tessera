import { subscribeIndexedText } from '../metadata';
import type { MetadataCache } from '../metadata/types';
import { isDiagramPath } from '../metadata/sourceFormat';
import { isMarkdown } from '../path';
import type { SettingsStore } from '../settings';
import type { Vault, VaultEntry } from '../vault';
import type { DocInput } from './core';
import type { SearchReply, SearchRequest } from './host';
import { validateQuery } from './query';
import { feedStructure } from './structureFeed';
import type { SearchEngine, SearchOptions, SearchResult } from './types';

export { parseQuery, validateQuery, type QueryNode } from './query';

const BATCH = 500;

function hasText(path: string): boolean {
  return isMarkdown(path) || path.toLowerCase().endsWith('.canvas') || isDiagramPath(path);
}

interface Backend {
  kind: 'worker' | 'thread';
  send: (m: SearchRequest) => void;
  dispose: () => void;
}

function connect(onReply: (r: SearchReply) => void, onFail: () => void): Backend {
  if (typeof Worker !== 'undefined') {
    try {
      const w = new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<SearchReply>) => onReply(ev.data);
      // A worker that fails to load would otherwise leave every query pending forever.
      w.onerror = () => onFail();
      return { kind: 'worker', send: (m) => w.postMessage(m), dispose: () => w.terminate() };
    } catch {
      // Fall through to the in-thread host.
    }
  }
  return inThread(onReply);
}

// The in-thread host pulls in the search core and the Markdown parser, so it loads only when the worker is missing.
function inThread(onReply: (r: SearchReply) => void): Backend {
  let host: ((m: SearchRequest) => void) | null = null;
  let queued: SearchRequest[] | null = [];
  void import('./host').then((m) => {
    if (!queued) return;
    host = m.createSearchHost(onReply);
    for (const msg of queued) host(msg);
    queued = null;
  });
  return {
    kind: 'thread',
    send: (msg) => (host ? host(msg) : queued?.push(msg)),
    dispose() {
      host = null;
      queued = null;
    },
  };
}

interface Pending {
  acc: SearchResult[];
  done: (r: SearchResult[]) => void;
  each?: (r: SearchResult[]) => void;
  skipped?: SearchOptions['onSkipped'];
}

class SearchEngineImpl implements SearchEngine {
  private backend: Backend;
  private pendingRenames: [from: string, to: string][] = [];
  /** Read by the perf tests: where queries run, how many ran and how many result chunks arrived. */
  readonly stats = { backend: 'worker' as Backend['kind'], queries: 0, chunks: 0, restored: 0, restoreMs: 0, loadMs: 0 };
  private pending = new Map<number, Pending>();
  private seq = 0;
  /** Background queries by message id; `done(null)` means the host stopped it and it should run again. */
  private background = new Map<number, { acc: SearchResult[]; done: (r: SearchResult[] | null) => void }>();
  private mid = 0;
  private withText = new Set<string>();
  private restoring = new Map<number, (paths: string[]) => void>();
  private loading: Promise<void> | null = null;
  private loaded = false;
  private unsubs: (() => void)[] = [];
  private shared: boolean;
  private persistWaiters: (() => void)[] = [];
  private persistSettled = false;

  constructor(private vault: Vault, private metadata: MetadataCache, private settings: SettingsStore) {
    const onReply = (r: SearchReply) => {
      if (r.persisted) {
        this.persistSettled = true;
        for (const w of this.persistWaiters.splice(0)) w();
        return;
      }
      const w = this.restoring.get(r.id);
      if (w) {
        this.restoring.delete(r.id);
        return w(r.paths ?? []);
      }
      const b = this.background.get(r.id);
      if (b) {
        b.acc.push(...r.results);
        if (r.done) {
          this.background.delete(r.id);
          b.done(r.canceled ? null : b.acc);
        }
        return;
      }
      const p = this.pending.get(r.id);
      if (!p) return;
      if (r.error) console.warn('search failed', r.error);
      if (r.results.length) {
        p.acc.push(...r.results);
        this.stats.chunks++;
        p.each?.(p.acc.slice());
      }
      if (r.done) {
        this.pending.delete(r.id);
        p.skipped?.(r.skipped ?? []);
        p.done(p.acc);
      }
    };
    this.backend = connect(onReply, () => {
      console.warn('search worker failed, searching on the main thread');
      this.backend.dispose();
      this.backend = inThread(onReply);
      this.stats.backend = 'thread';
      for (const w of this.restoring.values()) w([]);
      this.restoring.clear();
      this.backend.send({ type: 'open', vault: vault.cacheName });
      this.cancel();
      for (const b of this.background.values()) b.done(null);
      this.background.clear();
      this.withText.clear();
      this.loading = null;
      this.loaded = false;
      this.warm();
    });
    this.stats.backend = this.backend.kind;
    this.send({ type: 'open', vault: vault.cacheName });
    const unsubText = subscribeIndexedText(metadata, (items) => {
      const out: DocInput[] = [];
      for (const it of items) {
        const e = this.vault.get(it.path);
        out.push({ path: it.path, mtime: e?.stat.mtime ?? 0, ctime: e?.stat.ctime ?? 0, text: it.text });
        this.withText.add(it.path);
      }
      this.send({ type: 'set', items: out });
    });
    this.shared = unsubText !== null;
    if (unsubText) this.unsubs.push(unsubText);
    this.unsubs.push(feedStructure(vault, metadata, (items) => this.send({ type: 'structure', items })));
    this.unsubs.push(
      vault.on('create', (e) => this.onWrite(e)),
      vault.on('modify', (e) => this.onWrite(e)),
      vault.on('delete', (e) => {
        if (e.isFolder) return;
        this.withText.delete(e.path);
        this.send({ type: 'delete', paths: [e.path] });
      }),
      vault.on('rename', (e, old) => {
        if (e.isFolder) return;
        if (this.withText.delete(old)) this.withText.add(e.path);
        // A folder move emits one event per file; one message keeps the main thread out of 5,000 postMessage calls.
        if (!this.pendingRenames.length) queueMicrotask(() => this.flushRenames());
        this.pendingRenames.push([old, e.path]);
      }),
      vault.on('loaded', () => {
        this.send({ type: 'clear' });
        this.withText.clear();
        this.loading = null;
        this.loaded = false;
        this.warm();
      }),
    );
    // Warm the index in the background once the metadata pass has delivered what it read.
    void metadata.ready.then(() => this.warm());
  }

  private send(m: SearchRequest): void {
    this.flushRenames();
    this.backend.send(m);
  }

  private flushRenames(): void {
    if (!this.pendingRenames.length) return;
    const pairs = this.pendingRenames;
    this.pendingRenames = [];
    this.backend.send({ type: 'renames', pairs });
  }

  private onWrite(e: VaultEntry): void {
    if (e.isFolder) return;
    this.send({ type: 'set', items: [{ path: e.path, mtime: e.stat.mtime, ctime: e.stat.ctime, size: e.stat.size }] });
    // With the shared feed the metadata cache reads notes for us; canvases are always read here.
    if (hasText(e.path) && (!this.shared || !isMarkdown(e.path))) void this.readInto([e]);
  }

  private async readInto(entries: VaultEntry[]): Promise<void> {
    this.sendTexts(entries, await this.vault.fs.readTextMany(entries.map((e) => e.path)));
  }

  private sendTexts(entries: VaultEntry[], texts: (string | null)[]): void {
    const items: DocInput[] = [];
    entries.forEach((e, i) => {
      if (texts[i] === null) return;
      items.push({ path: e.path, mtime: e.stat.mtime, ctime: e.stat.ctime, text: texts[i] });
      this.withText.add(e.path);
    });
    if (items.length) this.send({ type: 'set', items });
  }

  /** Sends every file entry, takes what the persisted index still has, then reads the text neither it nor the metadata feed delivered. */
  ensureLoaded(): Promise<void> {
    this.loading ??= (async () => {
      const files = this.vault.files();
      const items: DocInput[] = files.map((f) => ({ path: f.path, mtime: f.stat.mtime, ctime: f.stat.ctime, size: f.stat.size }));
      for (let i = 0; i < items.length; i += 2000) this.send({ type: 'set', items: items.slice(i, i + 2000) });
      const t0 = performance.now();
      const taken = await this.restore();
      for (const p of taken) this.withText.add(p);
      this.stats.restored = taken.length;
      this.stats.restoreMs = performance.now() - t0;
      await this.readPipelined(files.filter((f) => hasText(f.path) && !this.withText.has(f.path)));
      this.stats.loadMs = performance.now() - t0;
      this.loaded = true;
      this.persistSettled = false;
      this.send({ type: 'loaded' });
    })().catch((err: unknown) => {
      this.loading = null;
      throw err;
    });
    return this.loading;
  }

  /** Loads the index in the background; a failed read is logged and the next search tries again. */
  private warm(): void {
    this.ensureLoaded().catch((err: unknown) => console.warn('search index could not load', err));
  }

  /** Lets the worker take unchanged notes from its persisted index; resolves to the paths it took. */
  private restore(): Promise<string[]> {
    return new Promise((resolve) => {
      const id = ++this.mid;
      this.restoring.set(id, resolve);
      this.send({ type: 'restore', id });
    });
  }

  /** Reads and sends texts in batches; the next batch is read while the current one is sent. */
  private async readPipelined(entries: VaultEntry[]): Promise<void> {
    const read = (i: number) => {
      if (i >= entries.length) return null;
      const batch = entries.slice(i, i + BATCH);
      const mtimes = batch.map((e) => e.stat.mtime);
      return this.vault.fs.readTextMany(batch.map((f) => f.path)).then((texts) =>
        // A note modified meanwhile was re-read through the metadata feed; keep that newer text.
        texts.map((t, k) => (batch[k].stat.mtime === mtimes[k] ? t : null)),
      );
    };
    let next = read(0);
    for (let i = 0; i < entries.length; i += BATCH) {
      const texts = await next!;
      next = read(i + BATCH);
      this.sendTexts(entries.slice(i, i + BATCH), texts);
    }
  }

  private cancel(): void {
    for (const p of this.pending.values()) p.done([]);
    this.pending.clear();
  }

  /**
   * Streams results through `onResults` as the worker ranks them. While note texts are still loading
   * (the first query after a warm start), the first answer covers what is loaded; the query then runs
   * again over everything and `onResults` gets the complete list once.
   */
  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    const id = ++this.seq;
    this.cancel();
    if (!query.trim() || validateQuery(query) !== null) return [];
    const { onResults, onSkipped, ...rest } = options;
    const load = this.ensureLoaded();
    const partial = !this.loaded;
    const run = (each?: (r: SearchResult[]) => void) =>
      new Promise<SearchResult[]>((done) => {
        const mid = ++this.mid;
        this.pending.set(mid, { acc: [], done, each, skipped: onSkipped });
        this.send({ type: 'query', id: mid, query, options: { ...rest, excluded: [...this.settings.store.files.excluded] } });
      });
    this.stats.queries++;
    const first = await run(onResults);
    if (id !== this.seq || !partial) return id === this.seq ? first : [];
    await load;
    if (id !== this.seq) return [];
    const full = await run();
    if (id !== this.seq) return [];
    onResults?.(full);
    return full;
  }

  async searchBackground(query: string, options: Omit<SearchOptions, 'onResults' | 'onSkipped'> = {}): Promise<SearchResult[]> {
    if (!query.trim() || validateQuery(query) !== null) return [];
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.ensureLoaded();
      const results = await new Promise<SearchResult[] | null>((done) => {
        const mid = ++this.mid;
        this.background.set(mid, { acc: [], done });
        this.send({ type: 'query', id: mid, query, options: { ...options, excluded: [...this.settings.store.files.excluded] }, background: true });
      });
      if (results) return results;
    }
    return [];
  }

  /** Resolves once the index is loaded and its write to IndexedDB (if one was due) has finished. */
  settled(): Promise<void> {
    return this.ensureLoaded().then(() => (this.persistSettled ? undefined : new Promise<void>((r) => this.persistWaiters.push(r))));
  }

  /** Resolves after the next write of the index to IndexedDB finishes. */
  nextWrite(): Promise<void> {
    return new Promise<void>((r) => this.persistWaiters.push(r));
  }

  validate(query: string): string | null {
    return validateQuery(query);
  }

  dispose(): void {
    for (const u of this.unsubs) u();
    for (const b of this.background.values()) b.done([]);
    this.background.clear();
    this.backend.dispose();
  }
}

/**
 * Resolves when the search index has loaded and finished writing itself to disk, the last large allocation
 * of a launch. Resolves at once for engines not made by `createSearchEngine`.
 */
export function searchSettled(engine: SearchEngine): Promise<void> {
  return engine instanceof SearchEngineImpl ? engine.settled() : Promise.resolve();
}

/** Resolves after the engine's next index write; never for engines not made by `createSearchEngine`. */
export function searchNextWrite(engine: SearchEngine): Promise<void> {
  return engine instanceof SearchEngineImpl ? engine.nextWrite() : new Promise(() => {});
}

export function createSearchEngine(vault: Vault, metadata: MetadataCache, settings: SettingsStore): SearchEngine {
  return new SearchEngineImpl(vault, metadata, settings);
}
