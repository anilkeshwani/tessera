import { createStore, delMany, promisifyRequest, setMany, type UseStore } from 'idb-keyval';
import { Emitter } from '../events';
import { formatLink } from '../links';
import { folderForNote } from '../folderNotes';
import { basename, dirname, isMarkdown, joinPath, normalizePath, relativePath } from '../path';
import type { SettingsStore } from '../settings';
import type { Vault, VaultEntry } from '../vault';
import type { ParseRequest, ParseResponse } from './indexer.worker';
import { yieldTask } from '../yieldTask';
import { isCurrentPack, lazyCache, linkPaths, tagNames, type PackedCache } from './packed';
import { PARSER_VERSION } from './parserVersion';
import { nestedPaths } from './propertyPath';
import type { Backlink, FileCache, IndexProgress, LinkRef, MetadataCache, MetadataEvents, PropertyType } from './types';

export { PARSER_VERSION } from './parserVersion';

const BATCH = 200;
/** Notes whose decoded FileCache view is kept, so repeated reads of open and recent notes decode once. */
const VIEW_CACHE = 64;
const PARSE_DEBOUNCE_MS = 30;
const RESOLVE_DEBOUNCE_MS = 100;
const PERSIST_DEBOUNCE_MS = 1000;
/** Persisted entries read per IndexedDB request; each read is deserialized in one task. */
const LOAD_CHUNK = 1000;
/** Longest stretch of synchronous index work before yielding to input and rendering. */
const SLICE_MS = 12;

/** Resolves after other tasks had a chance to run when `since` is older than SLICE_MS; returns the new slice start. */
async function yieldAfterSlice(since: number): Promise<number> {
  if (performance.now() - since < SLICE_MS) return since;
  await yieldTask();
  return performance.now();
}

export interface IndexedText {
  path: string;
  text: string;
}

type TextListener = (items: IndexedText[]) => void;

const textListeners = new WeakMap<MetadataCache, Set<TextListener>>();

const idleWaiters = new WeakMap<MetadataCache, () => Promise<void>>();
const drainWaiters = new WeakMap<MetadataCache, () => Promise<void>>();

/**
 * Receives the text of every Markdown file the cache reads (initial pass and incremental), so the
 * search index can skip a second read. Files restored from the persisted cache are not delivered.
 * Returns null when `cache` was not created by `createMetadataCache`.
 */
export function subscribeIndexedText(cache: MetadataCache, fn: TextListener): (() => void) | null {
  const set = textListeners.get(cache);
  if (!set) return null;
  set.add(fn);
  return () => set.delete(fn);
}

/**
 * Adds text from outside the Markdown pass, such as PDF text, to every indexed-text subscriber
 * (the search index). An empty `text` removes the path's text. Does nothing for a cache not
 * created by `createMetadataCache`.
 */
export function feedIndexedText(cache: MetadataCache, items: IndexedText[]): void {
  const set = textListeners.get(cache);
  if (!set || !items.length) return;
  for (const fn of set) {
    try {
      fn(items);
    } catch (err) {
      console.error('indexed text listener threw', err);
    }
  }
}

/**
 * Resolves after the initial index is ready and the persist flush it started has finished, which is
 * when indexing stops allocating. Resolves at once for caches not made by `createMetadataCache`.
 */
export async function metadataSettled(cache: MetadataCache): Promise<void> {
  if (!(cache instanceof MetadataCacheImpl)) return;
  await cache.ready;
  await cache.persisted;
}

/** Resolves once queued reparses and the debounced link resolution have run. For tests and link rewriting. */
export function metadataIdle(cache: MetadataCache): Promise<void> {
  return idleWaiters.get(cache)?.() ?? Promise.resolve();
}

/**
 * Resolves once vault events that arrived in a burst (a folder move) are applied to the path and name
 * indexes. Nothing else is awaited, so link lookups by path are current afterwards.
 */
export function metadataEventsApplied(cache: MetadataCache): Promise<void> {
  return drainWaiters.get(cache)?.() ?? Promise.resolve();
}

// ---- parsing pool ----

const isCanvas = (p: string) => p.toLowerCase().endsWith('.canvas');
/** Markdown notes and canvases are parsed for links; other files are only indexed by path. */
const isIndexed = (p: string) => isMarkdown(p) || isCanvas(p);
/** Must match `CANVAS_MARKER` in canvasLinks.ts, which stays out of the startup bundle. */
const forParse = (path: string, text: string) => (isCanvas(path) ? '\u0000tessera-canvas\u0000' + text : text);

interface ParsePool {
  parse(texts: string[]): Promise<PackedCache[]>;
  /** Ends the worker once its queue is empty; the next parse starts a new one. */
  release(): void;
  dispose(): void;
}

/** Where notes were parsed and how many came from the persisted cache. Read by the perf test. */
export interface IndexStats {
  workerParsed: number;
  mainThreadParsed: number;
  restored: number;
  /** Indexer workers started so far. */
  workersStarted?: number;
}

/** A worker idle this long after an incremental parse is ended, so its heap goes back to the OS. */
const WORKER_IDLE_MS = 60_000;

async function parseInThread(stats: IndexStats, texts: string[]): Promise<PackedCache[]> {
  stats.mainThreadParsed += texts.length;
  // The parser and its YAML library stay out of the startup bundle; workers parse normally.
  const [{ parseSource }, { pack }] = await Promise.all([import('./canvasLinks'), import('./packWrite')]);
  return texts.map((t) => pack(parseSource(t)));
}

function inThreadPool(stats: IndexStats): ParsePool {
  return {
    parse: (texts) => parseInThread(stats, texts),
    release() {},
    dispose() {},
  };
}

function createParsePool(stats: IndexStats): ParsePool {
  if (typeof Worker === 'undefined') return inThreadPool(stats);
  const inThread = (texts: string[]) => parseInThread(stats, texts);
  let worker: Worker | null = null;
  let broken = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let releaseWhenIdle = false;
  let seq = 0;
  const pending = new Map<number, { texts: string[]; resolve: (c: PackedCache[]) => void }>();
  const stop = () => {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    releaseWhenIdle = false;
    worker?.terminate();
    worker = null;
  };
  const fallBack = () => {
    // A broken worker must not stall indexing; finish everything on this thread instead.
    broken = true;
    stop();
    for (const [id, p] of pending) {
      pending.delete(id);
      void inThread(p.texts).then(p.resolve);
    }
  };
  const settle = () => {
    if (pending.size || !worker) return;
    if (releaseWhenIdle) stop();
    else {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stop, WORKER_IDLE_MS);
    }
  };
  const start = (): Worker | null => {
    if (worker || broken) return worker;
    try {
      worker = new Worker(new URL('./indexer.worker.ts', import.meta.url), { type: 'module' });
    } catch {
      broken = true;
      return null;
    }
    stats.workersStarted = (stats.workersStarted ?? 0) + 1;
    worker.onmessage = (ev: MessageEvent<ParseResponse>) => {
      const p = pending.get(ev.data.id);
      if (!p) return;
      pending.delete(ev.data.id);
      if ('packed' in ev.data) {
        stats.workerParsed += ev.data.packed.length;
        p.resolve(ev.data.packed);
      } else if ('caches' in ev.data) {
        stats.workerParsed += ev.data.caches.length;
        const { caches } = ev.data;
        void import('./packWrite').then(({ pack }) => p.resolve(caches.map(pack)));
      } else void inThread(p.texts).then(p.resolve);
      settle();
    };
    worker.onerror = fallBack;
    return worker;
  };
  return {
    parse(texts) {
      const w = start();
      if (!w) return inThread(texts);
      clearTimeout(idleTimer);
      idleTimer = undefined;
      releaseWhenIdle = false;
      const id = ++seq;
      return new Promise((resolve) => {
        pending.set(id, { texts, resolve });
        w.postMessage({ id, texts } satisfies ParseRequest);
      });
    },
    release() {
      releaseWhenIdle = true;
      settle();
    },
    dispose: stop,
  };
}

// ---- persistence ----

/** `c` carries its layout version (`PACK_FORMAT`) in `c.b[0]`; records of an older layout (or plain FileCaches) are parsed again. */
interface Persisted {
  m: number;
  s: number;
  v: number;
  c: PackedCache;
}

function openPersistStore(vaultName: string): UseStore | null {
  if (typeof indexedDB === 'undefined') return null;
  try {
    return createStore(`tessera-metadata:${vaultName}`, 'files');
  } catch {
    return null;
  }
}

// ---- helpers ----

function stripMdExt(name: string): string {
  if (name.endsWith('.md')) return name.slice(0, -3);
  if (name.endsWith('.markdown')) return name.slice(0, -9);
  return name;
}

/** Name key a file is found under: the stem for notes, the full name for other files. */
function fileKey(path: string): string {
  const name = basename(path).toLowerCase();
  return isMarkdown(path) ? stripMdExt(name) : name;
}

function linkKey(linkpath: string): string {
  return stripMdExt(basename(linkpath.replace(/\\/g, '/').replace(/\/+$/, '')).toLowerCase().normalize('NFC'));
}

function folderDistance(a: string, b: string): number {
  const x = a ? a.split('/') : [];
  const y = b ? b.split('/') : [];
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return x.length - i + (y.length - i);
}

function bump(map: Map<string, Map<string, number>>, a: string, b: string, by: number): void {
  let inner = map.get(a);
  if (!inner) {
    if (by <= 0) return;
    map.set(a, (inner = new Map()));
  }
  const n = (inner.get(b) ?? 0) + by;
  if (n > 0) inner.set(b, n);
  else inner.delete(b);
  if (!inner.size) map.delete(a);
}

function toStringList(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) return v.flatMap(toStringList);
  if (typeof v === 'object') return [];
  return [String(v)];
}

function frontmatterTags(fm: Record<string, unknown> | undefined): string[] {
  if (!fm) return [];
  const raw = fm.tags;
  const out: string[] = [];
  const items = typeof raw === 'string' ? raw.split(/[,\s]+/) : toStringList(raw);
  for (let t of items) {
    t = t.trim().replace(/^#/, '');
    if (t) out.push(t);
  }
  return out;
}

function inferType(name: string, v: unknown): PropertyType | null {
  const lower = name.toLowerCase();
  if (lower === 'tags') return 'tags';
  if (lower === 'aliases') return 'aliases';
  if (v === null || v === undefined) return null;
  if (Array.isArray(v)) return 'multitext';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'boolean') return 'checkbox';
  if (typeof v === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'date';
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v)) return 'datetime';
  }
  return 'text';
}

interface PropStat {
  display: string;
  count: number;
  types: Map<PropertyType, number>;
  values: Map<string, number>;
}

function summarize(stats: Map<string, PropStat>): Map<string, { count: number; type: PropertyType }> {
  const out = new Map<string, { count: number; type: PropertyType }>();
  for (const st of stats.values()) {
    let type: PropertyType = 'text';
    let best = 0;
    for (const [t, n] of st.types) if (n > best) [type, best] = [t, n];
    out.set(st.display, { count: st.count, type });
  }
  return out;
}

/**
 * Caches arrive through structured clone, which gives every note its own copy of strings such as
 * "paragraph", " " or a popular link target. Points repeats at the copy in `pool` (adding new ones),
 * which saves about 0.8 KB of heap per note. Values do not change.
 */
export function shareCacheStrings(cache: FileCache, pool: Map<string, string>): void {
  const one = (v: string): string => {
    const c = pool.get(v);
    if (c !== undefined) return c;
    pool.set(v, v);
    return v;
  };
  for (const sec of cache.sections) sec.type = one(sec.type) as typeof sec.type;
  for (const t of cache.tasks) t.status = one(t.status);
  for (const t of cache.tags) t.tag = one(t.tag);
  for (const list of [cache.links, cache.embeds]) {
    for (const l of list) {
      l.path = one(l.path);
      l.subpath = one(l.subpath);
    }
  }
}

type QueuedEvent = ['create' | 'modify' | 'delete', VaultEntry] | ['rename', VaultEntry, string];

class MetadataCacheImpl extends Emitter<MetadataEvents> implements MetadataCache {
  readonly ready: Promise<void>;
  initialIndexFailed = false;
  private markReady!: () => void;
  private started: Promise<void> | null = null;
  private unsubs: (() => void)[] = [];
  private pool: ParsePool | null = null;
  private store: UseStore | null;
  readonly textListeners = new Set<TextListener>();

  readonly stats: IndexStats = { workerParsed: 0, mainThreadParsed: 0, restored: 0 };

  private caches = new Map<string, PackedCache>();
  /** Decoded views of recently read notes, oldest first. */
  private views = new Map<string, FileCache>();
  private pathIndex = new Map<string, string>();
  private nameIndex = new Map<string, string[]>();
  private keySources = new Map<string, Set<string>>();
  readonly resolvedLinks = new Map<string, Map<string, number>>();
  readonly unresolvedLinks = new Map<string, Map<string, number>>();
  private backIndex = new Map<string, Map<string, number>>();
  private unresolvedBack = new Map<string, Map<string, number>>();
  private tagFiles = new Map<string, Set<string>>();
  private propStats = new Map<string, PropStat>();
  private pathStats = new Map<string, PropStat>();
  // Summary of pathStats, rebuilt on the first read after a change: rows and columns read it often.
  private pathSummary: Map<string, { count: number; type: PropertyType }> | null = null;

  private initializing = false;
  private queued: QueuedEvent[] = [];
  private dirty = new Set<string>();
  private resolveTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingParse = new Set<string>();
  private parseTimer: ReturnType<typeof setTimeout> | undefined;
  private parsing: Promise<void> | null = null;
  private generation = new Map<string, number>();
  private persistQueue = new Map<string, Persisted | null>();
  private persistTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private backlog: QueuedEvent[] = [];
  private backlogPos = 0;
  private draining: Promise<void> | null = null;
  private burstStart = 0;
  private resolving: Promise<void> | null = null;

  constructor(private vault: Vault, private settings: SettingsStore) {
    super();
    this.ready = new Promise((r) => (this.markReady = r));
    this.store = openPersistStore(vault.cacheName);
  }

  start(onProgress?: (p: IndexProgress) => void): Promise<void> {
    if (!this.started) this.started = this.init(onProgress).catch((err) => {
      this.initialIndexFailed = true;
      this.emit('failed');
      throw err;
    });
    return this.started;
  }

  private async init(onProgress?: (p: IndexProgress) => void): Promise<void> {
    this.pool = createParsePool(this.stats);
    const v = this.vault;
    const handle = (ev: QueuedEvent) => (this.initializing ? this.queued.push(ev) : this.enqueue(ev));
    this.unsubs.push(
      v.on('create', (e) => handle(['create', e])),
      v.on('modify', (e) => handle(['modify', e])),
      v.on('delete', (e) => handle(['delete', e])),
      v.on('rename', (e, old) => handle(['rename', e, old])),
      v.on('loaded', () => void this.fullIndex()),
    );
    await this.fullIndex(onProgress);
    this.markReady();
  }

  dispose(): void {
    this.disposed = true;
    for (const u of this.unsubs) u();
    this.unsubs = [];
    clearTimeout(this.resolveTimer);
    clearTimeout(this.parseTimer);
    void this.flushPersist();
    this.pool?.dispose();
  }

  // ---- initial index ----

  private async fullIndex(onProgress?: (p: IndexProgress) => void): Promise<void> {
    if (this.initializing) return;
    this.initializing = true;
    try {
      this.clear();
      this.backlog = [];
      this.backlogPos = 0;
      const files = this.vault.files();
      for (const f of files) this.addFile(f.path, false);
      const md = files.filter((f) => isIndexed(f.path));
      const persisted = await this.loadPersisted();
      if (this.disposed) return;
      const toParse: VaultEntry[] = [];
      let slice = performance.now();
      for (const f of md) {
        slice = await yieldAfterSlice(slice);
        const p = persisted.get(f.path);
        if (p && p.v === PARSER_VERSION && p.m === f.stat.mtime && p.s === f.stat.size && isCurrentPack(p.c)) {
          this.setCache(f.path, p.c, false);
          this.stats.restored++;
        }
        else toParse.push(f);
      }
      const total = md.length;
      let done = total - toParse.length;
      onProgress?.({ done, total });
      const read = (i: number) => (i < toParse.length ? this.vault.fs.readTextMany(toParse.slice(i, i + BATCH).map((f) => f.path)) : null);
      let nextRead = read(0);
      for (let i = 0; i < toParse.length; i += BATCH) {
        const batch = toParse.slice(i, i + BATCH);
        const texts = await nextRead!;
        nextRead = read(i + BATCH);
        const ok: VaultEntry[] = [];
        const okTexts: string[] = [];
        texts.forEach((t, k) => {
          if (t !== null) {
            ok.push(batch[k]);
            okTexts.push(t);
          }
        });
        this.deliverText(ok.map((f, k) => ({ path: f.path, text: okTexts[k] })));
        const caches = await this.pool!.parse(ok.map((f, k) => forParse(f.path, okTexts[k])));
        if (this.disposed) return;
        ok.forEach((f, k) => {
          this.setCache(f.path, caches[k], true);
          this.persistQueue.set(f.path, { m: f.stat.mtime, s: f.stat.size, v: PARSER_VERSION, c: caches[k] });
        });
        done += batch.length;
        onProgress?.({ done, total });
      }
      const present = new Set(md.map((f) => f.path));
      for (const key of persisted.keys()) if (!present.has(key)) this.persistQueue.set(key, null);
      this.dirty.clear();
      slice = performance.now();
      for (const source of [...this.caches.keys()]) {
        slice = await yieldAfterSlice(slice);
        if (this.disposed) return;
        this.resolveSource(source);
      }
      this.emit('resolved');
      // The initial pass leaves tens of MB of garbage in the worker's heap; ending the worker returns it at once.
      this.pool?.release();
      void this.flushPersist();
    } finally {
      this.initializing = false;
    }
    const q = this.queued;
    this.queued = [];
    for (const ev of q) this.apply(ev);
  }

  private clear(): void {
    for (const m of [this.caches, this.pathIndex, this.nameIndex, this.keySources, this.resolvedLinks,
      this.unresolvedLinks, this.backIndex, this.unresolvedBack, this.tagFiles, this.propStats, this.pathStats,
      this.views]) m.clear();
    this.pathSummary = null;
    this.dirty.clear();
  }

  private async loadPersisted(): Promise<Map<string, Persisted>> {
    const out = new Map<string, Persisted>();
    if (!this.store) return out;
    try {
      // Chunked so no single task deserializes the whole cache.
      let after: IDBValidKey | null = null;
      for (;;) {
        const range: IDBKeyRange | null = after === null ? null : IDBKeyRange.lowerBound(after, true);
        const [keys, values]: [IDBValidKey[], unknown[]] = await this.store('readonly', (s): Promise<[IDBValidKey[], unknown[]]> =>
          Promise.all([promisifyRequest(s.getAllKeys(range, LOAD_CHUNK)), promisifyRequest(s.getAll(range, LOAD_CHUNK))]),
        );
        keys.forEach((k, i) => {
          const v = values[i] as Persisted;
          if (v && typeof v === 'object' && v.c) out.set(k as string, v);
        });
        if (keys.length < LOAD_CHUNK) break;
        after = keys[keys.length - 1];
      }
    } catch {
      this.store = null;
    }
    return out;
  }

  private schedulePersist(): void {
    if (!this.store || this.persistTimer) return;
    this.persistTimer = setTimeout(() => void this.flushPersist(), PERSIST_DEBOUNCE_MS);
  }

  /** Settles when the last persist flush has finished. */
  persisted: Promise<void> = Promise.resolve();

  private flushPersist(): Promise<void> {
    const run = this.persistNow();
    this.persisted = run;
    return run;
  }

  private async persistNow(): Promise<void> {
    clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
    const q = this.persistQueue;
    this.persistQueue = new Map();
    if (!this.store || !q.size) return;
    const sets: [string, Persisted][] = [];
    const dels: string[] = [];
    for (const [k, v] of q) (v ? sets.push([k, v]) : dels.push(k));
    try {
      for (let i = 0; i < sets.length; i += 500) await setMany(sets.slice(i, i + 500), this.store);
      if (dels.length) await delMany(dels, this.store);
    } catch (err) {
      console.warn('metadata cache could not be persisted', err);
    }
  }

  private deliverText(items: IndexedText[]): void {
    if (!items.length) return;
    for (const fn of this.textListeners) {
      try {
        fn(items);
      } catch (err) {
        console.error('indexed text listener threw', err);
      }
    }
  }

  // ---- incremental updates ----

  /**
   * Applies an event now, unless the events of this task have already used a slice. A folder move
   * emits one rename per file in one loop; the rest of the burst is applied in later tasks, in order,
   * so no frame waits for all of them.
   */
  private enqueue(ev: QueuedEvent): void {
    if (this.draining) {
      this.backlog.push(ev);
      return;
    }
    const now = performance.now();
    if (!this.burstStart) {
      this.burstStart = now;
      queueMicrotask(() => (this.burstStart = 0));
    }
    if (now - this.burstStart < SLICE_MS) {
      this.apply(ev);
      return;
    }
    this.backlog.push(ev);
    this.draining = this.drainBacklog().finally(() => (this.draining = null));
  }

  private async drainBacklog(): Promise<void> {
    while (this.backlogPos < this.backlog.length && !this.disposed) {
      await yieldTask();
      const start = performance.now();
      while (this.backlogPos < this.backlog.length && performance.now() - start < SLICE_MS) this.apply(this.backlog[this.backlogPos++]);
    }
    this.backlog = [];
    this.backlogPos = 0;
  }

  private apply(ev: QueuedEvent): void {
    const entry = ev[1];
    if (entry.isFolder) {
      this.markKeyDirty(linkKey(entry.path));
      if (ev[0] === 'rename') this.markKeyDirty(linkKey(ev[2]));
      this.scheduleResolve();
      return;
    }
    switch (ev[0]) {
      case 'create':
        this.addFile(entry.path, true);
        if (isIndexed(entry.path)) this.queueParse(entry.path);
        break;
      case 'modify':
        if (isIndexed(entry.path)) this.queueParse(entry.path);
        break;
      case 'delete':
        this.removeFile(entry.path);
        this.pendingParse.delete(entry.path);
        if (this.caches.has(entry.path)) {
          this.dropCache(entry.path);
          this.persistQueue.set(entry.path, null);
          this.schedulePersist();
          this.emit('deleted', entry.path);
        }
        break;
      case 'rename':
        this.rename(entry, ev[2]);
        break;
    }
    this.scheduleResolve();
  }

  private rename(entry: VaultEntry, old: string): void {
    const path = entry.path;
    this.removeFile(old);
    this.addFile(path, true);
    if (this.pendingParse.delete(old)) this.pendingParse.add(path);
    this.generation.set(path, (this.generation.get(old) ?? 0) + 1);
    this.generation.delete(old);
    const cache = this.caches.get(old);
    if (cache) {
      const view = this.views.get(old);
      this.dropCache(old);
      this.persistQueue.set(old, null);
      this.emit('deleted', old);
      if (isIndexed(path) && isCanvas(path) === isCanvas(old)) {
        this.setCache(path, cache, true, view);
        this.persistQueue.set(path, { m: entry.stat.mtime, s: entry.stat.size, v: PARSER_VERSION, c: cache });
      } else if (isIndexed(path)) this.queueParse(path);
      this.schedulePersist();
    } else if (isIndexed(path)) {
      this.queueParse(path);
    }
  }

  private queueParse(path: string): void {
    this.pendingParse.add(path);
    this.generation.set(path, (this.generation.get(path) ?? 0) + 1);
    if (!this.parseTimer) this.parseTimer = setTimeout(() => void this.flushParse(), PARSE_DEBOUNCE_MS);
  }

  private async flushParse(): Promise<void> {
    clearTimeout(this.parseTimer);
    this.parseTimer = undefined;
    while (this.parsing) await this.parsing;
    if (!this.pendingParse.size || this.disposed) return;
    const paths = [...this.pendingParse].slice(0, BATCH);
    for (const p of paths) this.pendingParse.delete(p);
    const run = async () => {
      const gens = paths.map((p) => this.generation.get(p));
      const texts = await this.vault.fs.readTextMany(paths);
      const ok: number[] = [];
      for (let i = 0; i < paths.length; i++) if (texts[i] !== null) ok.push(i);
      this.deliverText(ok.map((i) => ({ path: paths[i], text: texts[i]! })));
      const caches = await this.pool!.parse(ok.map((i) => forParse(paths[i], texts[i]!)));
      if (this.disposed) return;
      ok.forEach((i, k) => {
        const path = paths[i];
        const entry = this.vault.get(path);
        if (!entry || entry.isFolder || this.generation.get(path) !== gens[i]) return;
        this.setCache(path, caches[k], true);
        this.persistQueue.set(path, { m: entry.stat.mtime, s: entry.stat.size, v: PARSER_VERSION, c: caches[k] });
      });
      this.schedulePersist();
      this.scheduleResolve();
    };
    this.parsing = run().finally(() => (this.parsing = null));
    await this.parsing;
    // flushParse serializes itself on `parsing`, so a debounce timer armed meanwhile cannot double-parse.
    if (this.pendingParse.size && !this.parseTimer) void yieldTask().then(() => this.flushParse());
  }

  private scheduleResolve(): void {
    if (this.initializing) return;
    clearTimeout(this.resolveTimer);
    this.resolveTimer = setTimeout(() => this.flushResolve(), RESOLVE_DEBOUNCE_MS);
  }

  /** Resolves the dirty sources in slices, so a folder move that dirtied thousands of notes does not hold one frame. */
  private flushResolve(): void {
    clearTimeout(this.resolveTimer);
    this.resolveTimer = undefined;
    if (this.resolving) return;
    if (this.resolveSlice()) {
      this.emit('resolved');
      return;
    }
    this.resolving = (async () => {
      do await yieldTask();
      while (!this.disposed && !this.resolveSlice());
      this.emit('resolved');
    })().finally(() => {
      this.resolving = null;
      if (this.dirty.size && !this.resolveTimer) this.scheduleResolve();
    });
  }

  /** Returns true when no dirty source is left. */
  private resolveSlice(): boolean {
    const start = performance.now();
    for (const s of this.dirty) {
      if (performance.now() - start > SLICE_MS) return false;
      this.dirty.delete(s);
      this.resolveSource(s);
    }
    return true;
  }

  async eventsApplied(): Promise<void> {
    while (this.draining) await this.draining;
  }

  async idle(): Promise<void> {
    if (this.started) await this.ready;
    for (;;) {
      if (this.draining) await this.draining;
      else if (this.resolving) await this.resolving;
      else if (this.parsing) await this.parsing;
      else if (this.pendingParse.size) await this.flushParse();
      else if (this.resolveTimer || this.dirty.size) this.flushResolve();
      else break;
    }
  }

  // ---- file name indexes ----

  private addFile(path: string, markDirty: boolean): void {
    this.pathIndex.set(path.toLowerCase(), path);
    const key = fileKey(path);
    const list = this.nameIndex.get(key);
    if (list) {
      if (!list.includes(path)) list.push(path);
    } else this.nameIndex.set(key, [path]);
    if (markDirty) this.markKeyDirty(key);
  }

  private removeFile(path: string): void {
    if (this.pathIndex.get(path.toLowerCase()) === path) this.pathIndex.delete(path.toLowerCase());
    const key = fileKey(path);
    const list = this.nameIndex.get(key);
    if (list) {
      const i = list.indexOf(path);
      if (i >= 0) list.splice(i, 1);
      if (!list.length) this.nameIndex.delete(key);
    }
    this.markKeyDirty(key);
    for (const source of this.backIndex.get(path)?.keys() ?? []) this.dirty.add(source);
  }

  private markKeyDirty(key: string): void {
    for (const s of this.keySources.get(key) ?? []) this.dirty.add(s);
  }

  // ---- per-file contributions ----

  /** The decoded view of a note, kept in a small LRU so open notes decode once. */
  private view(path: string): FileCache | undefined {
    let v = this.views.get(path);
    if (v) {
      this.views.delete(path);
      this.views.set(path, v);
      return v;
    }
    const p = this.caches.get(path);
    if (!p) return undefined;
    v = lazyCache(p);
    this.keepView(path, v);
    return v;
  }

  private keepView(path: string, v: FileCache): void {
    this.views.delete(path);
    this.views.set(path, v);
    if (this.views.size > VIEW_CACHE) this.views.delete(this.views.keys().next().value!);
  }

  packed(path: string): PackedCache | undefined {
    return this.caches.get(path);
  }

  /**
   * What one note adds to the shared indexes. Recomputed from the packed cache when the note goes away
   * instead of being kept per note, which saved about 15 MB of maps on a 25,000-note vault.
   */
  private contributions(cache: PackedCache): { keys: Set<string>; tags: Set<string>; props: [string, unknown][]; paths: [string, unknown][] } {
    const keys = new Set<string>();
    for (const lp of linkPaths(cache)) if (lp) keys.add(linkKey(lp));
    const tags = new Set<string>();
    const addTag = (t: string) => {
      const parts = t.toLowerCase().split('/');
      for (let i = 1; i <= parts.length; i++) if (parts[i - 1]) tags.add('#' + parts.slice(0, i).join('/'));
    };
    for (const t of tagNames(cache)) addTag(t.slice(1));
    for (const t of frontmatterTags(cache.fm)) addTag(t);
    const fm = cache.fm ?? {};
    const paths: [string, unknown][] = [];
    const seenPaths = new Set<string>();
    for (const e of nestedPaths(fm, 500)) {
      if (seenPaths.has(e.path.toLowerCase())) continue;
      seenPaths.add(e.path.toLowerCase());
      paths.push([e.path, e.group ? undefined : e.value]);
    }
    return { keys, tags, props: Object.entries(fm), paths };
  }

  private setCache(path: string, cache: PackedCache, emit: boolean, view?: FileCache): void {
    if (this.caches.has(path)) this.removeContributions(path);
    this.views.delete(path);
    this.caches.set(path, cache);
    const { keys, tags, props, paths } = this.contributions(cache);
    for (const k of keys) {
      let set = this.keySources.get(k);
      if (!set) this.keySources.set(k, (set = new Set()));
      set.add(path);
    }
    for (const t of tags) {
      let set = this.tagFiles.get(t);
      if (!set) this.tagFiles.set(t, (set = new Set()));
      set.add(path);
    }
    const count = (stats: Map<string, PropStat>, name: string, v: unknown) => {
      const key = name.toLowerCase();
      const type = inferType(name, v);
      let st = stats.get(key);
      if (!st) stats.set(key, (st = { display: name, count: 0, types: new Map(), values: new Map() }));
      st.count++;
      if (type) st.types.set(type, (st.types.get(type) ?? 0) + 1);
      for (const val of toStringList(v)) st.values.set(val, (st.values.get(val) ?? 0) + 1);
    };
    for (const [name, v] of props) count(this.propStats, name, v);
    if (paths.length) this.pathSummary = null;
    for (const [name, v] of paths) count(this.pathStats, name, v);
    this.dirty.add(path);
    if (emit) {
      // Listeners get a lazy view, so one that reads only the path decodes nothing.
      const v = view ?? lazyCache(cache);
      this.keepView(path, v);
      this.emit('changed', path, v);
    }
  }

  /** Undoes `setCache`'s additions; must run while `caches` still holds the note's old cache. */
  private removeContributions(path: string): void {
    const cache = this.caches.get(path);
    if (!cache) return;
    const { keys, tags, props, paths } = this.contributions(cache);
    for (const k of keys) {
      const set = this.keySources.get(k);
      set?.delete(path);
      if (set && !set.size) this.keySources.delete(k);
    }
    for (const t of tags) {
      const set = this.tagFiles.get(t);
      set?.delete(path);
      if (set && !set.size) this.tagFiles.delete(t);
    }
    const dec = (m: Map<string, number>, k: string) => {
      const n = (m.get(k) ?? 1) - 1;
      if (n > 0) m.set(k, n);
      else m.delete(k);
    };
    const uncount = (stats: Map<string, PropStat>, name: string, v: unknown) => {
      const key = name.toLowerCase();
      const st = stats.get(key);
      if (!st) return;
      st.count--;
      const type = inferType(name, v);
      if (type) dec(st.types as Map<string, number>, type);
      for (const val of toStringList(v)) dec(st.values, val);
      if (st.count <= 0) stats.delete(key);
    };
    for (const [name, v] of props) uncount(this.propStats, name, v);
    if (paths.length) this.pathSummary = null;
    for (const [name, v] of paths) uncount(this.pathStats, name, v);
  }

  private dropCache(path: string): void {
    this.removeContributions(path);
    this.caches.delete(path);
    this.views.delete(path);
    this.clearResolution(path);
    this.dirty.delete(path);
  }

  // ---- link graph ----

  private clearResolution(source: string): void {
    for (const [t, n] of this.resolvedLinks.get(source) ?? []) bump(this.backIndex, t, source, -n);
    for (const [name, n] of this.unresolvedLinks.get(source) ?? []) bump(this.unresolvedBack, name.toLowerCase(), source, -n);
    this.resolvedLinks.delete(source);
    this.unresolvedLinks.delete(source);
  }

  private resolveSource(source: string): void {
    this.clearResolution(source);
    const cache = this.caches.get(source);
    if (!cache) return;
    const resolved = new Map<string, number>();
    const unresolved = new Map<string, number>();
    for (const lp of linkPaths(cache)) {
      if (!lp) continue;
      const t = this.resolve(lp, source);
      if (t) resolved.set(t, (resolved.get(t) ?? 0) + 1);
      else unresolved.set(lp, (unresolved.get(lp) ?? 0) + 1);
    }
    if (resolved.size) this.resolvedLinks.set(source, resolved);
    if (unresolved.size) this.unresolvedLinks.set(source, unresolved);
    for (const [t, n] of resolved) bump(this.backIndex, t, source, n);
    for (const [name, n] of unresolved) bump(this.unresolvedBack, name.toLowerCase(), source, n);
  }

  private exact(p: string): string | null {
    const l = normalizePath(p).toLowerCase();
    if (!l) return null;
    return this.pathIndex.get(l) ?? this.pathIndex.get(l + '.md') ?? null;
  }

  resolve(linkpath: string, sourcePath: string): string | null {
    if (!linkpath.trim().endsWith('/')) {
      const file = this.resolveFile(linkpath, sourcePath);
      if (file) return file;
    }
    const lp = linkpath.trim().replace(/\\/g, '/');
    if (!lp) return null;
    const exact = (p: string) => {
      const e = this.vault.findCaseInsensitive(normalizePath(p));
      return e?.isFolder ? e.path : null;
    };
    if (lp.startsWith('/')) return exact(lp);
    if (lp.startsWith('./') || lp.startsWith('../')) return exact(joinPath(dirname(sourcePath), lp));
    const lower = normalizePath(lp).toLowerCase();
    const folders = this.vault.foldersNamed(basename(lower));
    if (!folders) return null;
    const direct = exact(lp) ?? exact(joinPath(dirname(sourcePath), lp));
    if (direct) return direct;
    const candidates = [...folders].filter((p) => p.toLowerCase() === lower || p.toLowerCase().endsWith('/' + lower));
    return this.closest(candidates, sourcePath);
  }

  private resolveFile(linkpath: string, sourcePath: string): string | null {
    let lp = linkpath.trim().replace(/\\/g, '/');
    if (!lp) return null;
    lp = lp.normalize('NFC');
    if (lp.startsWith('/')) return this.exact(lp);
    if (lp.startsWith('./') || lp.startsWith('../')) return this.exact(joinPath(dirname(sourcePath), lp));
    const direct = this.exact(lp);
    if (direct) return direct;
    const hasSlash = lp.includes('/');
    if (hasSlash) {
      const rel = this.exact(joinPath(dirname(sourcePath), lp));
      if (rel) return rel;
    }
    const cands = this.nameIndex.get(linkKey(lp));
    if (!cands?.length) return null;
    let list = cands;
    if (hasSlash) {
      const lower = normalizePath(lp).toLowerCase();
      list = cands.filter((c) => {
        const cl = c.toLowerCase();
        const bare = stripMdExt(cl);
        return cl === lower || bare === lower || cl.endsWith('/' + lower) || bare.endsWith('/' + lower);
      });
      if (!list.length) return null;
    }
    return this.closest(list, sourcePath);
  }

  private closest(list: string[], sourcePath: string): string | null {
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    const from = dirname(sourcePath);
    let best = list[0];
    let bestD = Infinity;
    let bestDepth = Infinity;
    for (const c of list) {
      const d = folderDistance(from, dirname(c));
      const depth = c.split('/').length;
      if (d < bestD || (d === bestD && (depth < bestDepth || (depth === bestDepth && c < best)))) {
        best = c;
        bestD = d;
        bestDepth = depth;
      }
    }
    return best;
  }

  backlinks(path: string): Backlink[] {
    const out: Backlink[] = [];
    const folder = folderForNote(this.vault, this.settings.store.files, path);
    const sources = new Set(this.backIndex.get(path)?.keys());
    if (folder) for (const source of this.backIndex.get(folder)?.keys() ?? []) sources.add(source);
    for (const source of sources) {
      const cache = this.view(source);
      if (!cache) continue;
      // Link targets are resolved again here; storing them per link for every note cost memory.
      const refs = this.refsOf(cache, source).filter(([, t]) => t === path || (folder !== null && t === folder)).map(([ref]) => ref);
      if (refs.length) out.push({ source, refs });
    }
    return out;
  }

  backlinksToUnresolved(name: string): Backlink[] {
    const lower = name.toLowerCase();
    const out: Backlink[] = [];
    for (const source of this.unresolvedBack.get(lower)?.keys() ?? []) {
      const cache = this.view(source);
      if (!cache) continue;
      const refs = this.refsOf(cache, source).filter(([ref, t]) => t === null && ref.path && ref.path.toLowerCase() === lower).map(([ref]) => ref);
      if (refs.length) out.push({ source, refs });
    }
    return out;
  }

  /** Each link and embed of a note with the path it resolves to (null when unresolved or empty). */
  private refsOf(cache: FileCache, source: string): [LinkRef, string | null][] {
    return [...cache.links, ...cache.embeds].map((ref) => [ref, ref.path ? this.resolve(ref.path, source) : null]);
  }

  // ---- queries ----

  getCache(path: string): FileCache | undefined {
    return this.view(path);
  }

  indexedNotes(): IterableIterator<string> {
    return this.caches.keys();
  }

  noteCounts(): { notes: number; tags: number } {
    return { notes: this.caches.size, tags: this.tagFiles.size };
  }

  allTags(path: string): string[] {
    const cache = this.caches.get(path);
    if (!cache) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    const add = (t: string) => {
      const l = t.toLowerCase();
      if (seen.has(l)) return;
      seen.add(l);
      out.push('#' + t);
    };
    for (const t of frontmatterTags(cache.fm)) add(t);
    for (const t of tagNames(cache)) add(t.slice(1));
    return out;
  }

  aliases(path: string): string[] {
    const fm = this.caches.get(path)?.fm;
    if (!fm) return [];
    const raw = fm.aliases;
    const items = typeof raw === 'string' ? raw.split(',') : toStringList(raw);
    return items.map((s) => s.trim()).filter(Boolean);
  }

  tagCounts(): Map<string, number> {
    const out = new Map<string, number>();
    for (const [t, set] of this.tagFiles) out.set(t, set.size);
    return out;
  }

  filesWithTag(tag: string): string[] {
    const t = '#' + tag.replace(/^#/, '').toLowerCase();
    return [...(this.tagFiles.get(t) ?? [])];
  }

  propertyNames(): Map<string, { count: number; type: PropertyType }> {
    return summarize(this.propStats);
  }

  propertyPaths(): Map<string, { count: number; type: PropertyType }> {
    return (this.pathSummary ??= summarize(this.pathStats));
  }

  propertyValues(name: string): string[] {
    const st = this.propStats.get(name.toLowerCase()) ?? this.pathStats.get(name.toLowerCase());
    if (!st) return [];
    return [...st.values.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
  }

  generateLink(targetPath: string, sourcePath: string, subpath?: string, alias?: string): string {
    const f = this.settings.store.files;
    if (this.vault.get(normalizePath(targetPath))?.isFolder) {
      const folder = normalizePath(targetPath);
      let path = folder + '/';
      if (f.newLinkFormat === 'relative') {
        path = relativePath(dirname(sourcePath), path);
        if (!path.startsWith('../')) path = './' + path;
      }
      return formatLink(path, sourcePath, { useWikilinks: f.useWikilinks, newLinkFormat: 'absolute' }, false, subpath, alias ?? (f.useWikilinks ? undefined : basename(folder)));
    }
    const unique = (this.nameIndex.get(fileKey(targetPath))?.length ?? 0) <= 1;
    return formatLink(targetPath, sourcePath, { useWikilinks: f.useWikilinks, newLinkFormat: f.newLinkFormat }, unique, subpath, alias);
  }

  /** True when `targetPath`'s link name is shared by no other file. */
  isNameUnique(targetPath: string): boolean {
    return (this.nameIndex.get(fileKey(targetPath))?.length ?? 0) <= 1;
  }
}

/**
 * The packed form of a note's cache, for readers that walk every note (the search structure feed) and
 * should not decode each one. Undefined for caches not made by `createMetadataCache`.
 */
export function packedCache(cache: MetadataCache, path: string): PackedCache | undefined {
  return cache instanceof MetadataCacheImpl ? cache.packed(path) : undefined;
}

/** True when no other file shares the link name of `targetPath`; false for caches not made here. */
export function isLinkNameUnique(cache: MetadataCache, targetPath: string): boolean {
  return cache instanceof MetadataCacheImpl ? cache.isNameUnique(targetPath) : true;
}

export function createMetadataCache(vault: Vault, settings: SettingsStore): MetadataCache {
  const cache = new MetadataCacheImpl(vault, settings);
  textListeners.set(cache, cache.textListeners);

  idleWaiters.set(cache, () => cache.idle());
  drainWaiters.set(cache, () => cache.eventsApplied());
  return cache;
}
