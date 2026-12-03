import { subscribeIndexedText } from '../metadata';
import type { MetadataCache } from '../metadata/types';
import { isMarkdown } from '../path';
import type { SettingsStore } from '../settings';
import type { Vault, VaultEntry } from '../vault';
import type { DocInput } from './core';
import { createSearchHost, type SearchReply, type SearchRequest } from './host';
import { validateQuery } from './query';
import type { SearchEngine, SearchOptions, SearchResult } from './types';

export { parseQuery, validateQuery, type QueryNode } from './query';

const BATCH = 200;

function hasText(path: string): boolean {
  return isMarkdown(path) || path.toLowerCase().endsWith('.canvas');
}

function connect(onReply: (r: SearchReply) => void): { send: (m: SearchRequest) => void; dispose: () => void } {
  if (typeof Worker !== 'undefined') {
    try {
      const w = new Worker(new URL('./search.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (ev: MessageEvent<SearchReply>) => onReply(ev.data);
      return { send: (m) => w.postMessage(m), dispose: () => w.terminate() };
    } catch {
      // Fall through to the in-thread host.
    }
  }
  const handle = createSearchHost(onReply);
  return { send: handle, dispose() {} };
}

class SearchEngineImpl implements SearchEngine {
  private backend: ReturnType<typeof connect>;
  private pending = new Map<number, (r: SearchResult[]) => void>();
  private seq = 0;
  private withText = new Set<string>();
  private loading: Promise<void> | null = null;
  private unsubs: (() => void)[] = [];
  private shared: boolean;

  constructor(private vault: Vault, private metadata: MetadataCache, private settings: SettingsStore) {
    this.backend = connect((r) => {
      const resolve = this.pending.get(r.id);
      if (!resolve) return;
      this.pending.delete(r.id);
      if (r.error) console.warn('search failed', r.error);
      resolve(r.results);
    });
    const unsubText = subscribeIndexedText(metadata, (items) => {
      const out: DocInput[] = [];
      for (const it of items) {
        const e = this.vault.get(it.path);
        out.push({ path: it.path, mtime: e?.stat.mtime ?? 0, ctime: e?.stat.ctime ?? 0, text: it.text });
        this.withText.add(it.path);
      }
      this.backend.send({ type: 'set', items: out });
    });
    this.shared = unsubText !== null;
    if (unsubText) this.unsubs.push(unsubText);
    this.unsubs.push(
      vault.on('create', (e) => this.onWrite(e)),
      vault.on('modify', (e) => this.onWrite(e)),
      vault.on('delete', (e) => {
        if (e.isFolder) return;
        this.withText.delete(e.path);
        this.backend.send({ type: 'delete', paths: [e.path] });
      }),
      vault.on('rename', (e, old) => {
        if (e.isFolder) return;
        if (this.withText.delete(old)) this.withText.add(e.path);
        this.backend.send({ type: 'rename', from: old, to: e.path });
      }),
      vault.on('loaded', () => {
        this.backend.send({ type: 'clear' });
        this.withText.clear();
        this.loading = null;
        void this.ensureLoaded();
      }),
    );
    // Warm the index in the background once the metadata pass has delivered what it read.
    void metadata.ready.then(() => this.ensureLoaded());
  }

  private onWrite(e: VaultEntry): void {
    if (e.isFolder) return;
    this.backend.send({ type: 'set', items: [{ path: e.path, mtime: e.stat.mtime, ctime: e.stat.ctime }] });
    // With the shared feed the metadata cache reads notes for us; canvases are always read here.
    if (hasText(e.path) && (!this.shared || !isMarkdown(e.path))) void this.readInto([e]);
  }

  private async readInto(entries: VaultEntry[]): Promise<void> {
    const texts = await this.vault.fs.readTextMany(entries.map((e) => e.path));
    const items: DocInput[] = [];
    entries.forEach((e, i) => {
      if (texts[i] === null) return;
      items.push({ path: e.path, mtime: e.stat.mtime, ctime: e.stat.ctime, text: texts[i] });
      this.withText.add(e.path);
    });
    if (items.length) this.backend.send({ type: 'set', items });
  }

  /** Sends every file entry and reads the text the metadata feed has not delivered (unchanged files on a warm start). */
  ensureLoaded(): Promise<void> {
    this.loading ??= (async () => {
      const files = this.vault.files();
      const items: DocInput[] = files.map((f) => ({ path: f.path, mtime: f.stat.mtime, ctime: f.stat.ctime }));
      for (let i = 0; i < items.length; i += 2000) this.backend.send({ type: 'set', items: items.slice(i, i + 2000) });
      const missing = files.filter((f) => hasText(f.path) && !this.withText.has(f.path));
      for (let i = 0; i < missing.length; i += BATCH) await this.readInto(missing.slice(i, i + BATCH));
    })();
    return this.loading;
  }

  async search(query: string, options: SearchOptions = {}): Promise<SearchResult[]> {
    const id = ++this.seq;
    for (const resolve of this.pending.values()) resolve([]);
    this.pending.clear();
    if (!query.trim() || validateQuery(query) !== null) return [];
    await this.ensureLoaded();
    if (id !== this.seq) return [];
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.backend.send({ type: 'query', id, query, options: { ...options, excluded: [...this.settings.store.files.excluded] } });
    });
  }

  validate(query: string): string | null {
    return validateQuery(query);
  }

  dispose(): void {
    for (const u of this.unsubs) u();
    this.backend.dispose();
  }
}

export function createSearchEngine(vault: Vault, metadata: MetadataCache, settings: SettingsStore): SearchEngine {
  return new SearchEngineImpl(vault, metadata, settings);
}
