import type { App } from '@/core/app';
import type { VaultEntry } from '@/core/vault';
import { basename, isMarkdown } from '@/core/path';
import { metadataIdle } from '@/core/metadata';
import { yieldTask } from '@/core/yieldTask';
import { openDocs } from '@/editor/doc/openDocs';
import { localTarget, matchesIgnore, sourceReferences, strings, type SourceReferences } from './references';

export interface MissingAttachment { source: string; target: string; line: number; from: number; to: number }
export interface AttachmentScan {
  unused: VaultEntry[];
  possible: { entry: VaultEntry; sources: string[] }[];
  missing: MissingAttachment[];
  references: Map<string, Set<string>>;
  computed: Set<string>;
  errors: string[];
  warnings: string[];
  elapsedMs: number;
  maxSliceMs: number;
  configuration: string;
}
export interface ScanOptions { signal?: AbortSignal; progress?: (done: number, total: number) => void }
export type ScanApp = Pick<App, 'vault' | 'metadata' | 'settings'> & Partial<Pick<App, 'workspace'>>;
const READ_AHEAD = 16;

export async function configurationStamp(app: ScanApp, signal?: AbortSignal): Promise<string> {
  const folders = ['.tessera'];
  const files: string[] = [];
  while (folders.length) {
    signal?.throwIfAborted();
    const folder = folders.pop()!;
    if (!await app.vault.fs.stat(folder)) continue;
    for (const entry of await app.vault.fs.list(folder)) {
      if (entry.stat.type === 'folder') folders.push(entry.path);
      else if (/\.css$/i.test(entry.path)) files.push(`${entry.path}:${entry.stat.size}:${entry.stat.mtime}`);
    }
    await yieldTask();
  }
  return files.sort().join('\n');
}

async function indexReady(app: ScanApp, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!signal) return metadataIdle(app.metadata);
  let abort: () => void = () => {};
  try {
    await Promise.race([metadataIdle(app.metadata), new Promise<never>((_, reject) => {
      abort = () => reject(new DOMException('Scan canceled', 'AbortError'));
      signal.addEventListener('abort', abort, { once: true });
    })]);
  } finally { signal.removeEventListener('abort', abort); }
}

function reader(signal?: AbortSignal) {
  const worker = typeof Worker === 'undefined' ? null : new Worker(new URL('./references.worker.ts', import.meta.url), { type: 'module' });
  let rejectPending: ((reason: Error) => void) | undefined;
  const abort = () => { worker?.terminate(); rejectPending?.(new DOMException('Scan canceled', 'AbortError')); };
  signal?.addEventListener('abort', abort, { once: true });
  return {
    read: (text: string, kind: Parameters<typeof sourceReferences>[1]): Promise<SourceReferences> => {
      signal?.throwIfAborted();
      if (!worker) return Promise.resolve(sourceReferences(text, kind));
      return new Promise((resolve, reject) => {
        rejectPending = reject;
        worker.onmessage = (e: MessageEvent<SourceReferences>) => { rejectPending = undefined; resolve(e.data); };
        worker.onerror = () => reject(new Error('Attachment reference worker failed.'));
        worker.postMessage({ text, kind });
      });
    },
    dispose() { worker?.terminate(); signal?.removeEventListener('abort', abort); },
  };
}

export function excludedAttachment(app: ScanApp, path: string): boolean {
  if (isMarkdown(path) || /\.(?:base|canvas)$/i.test(path)) return true;
  if (path.split('/').some((s) => s.startsWith('.'))) return true;
  const patterns = [app.settings.store.templates.folder, ...app.settings.store.files.excluded, ...(app.settings.store.files.attachmentIgnore ?? [])];
  return patterns.some((pattern) => matchesIgnore(path, pattern));
}

export async function scanAttachments(app: ScanApp, options: ScanOptions = {}): Promise<AttachmentScan> {
  const started = performance.now();
  const result: AttachmentScan = { unused: [], possible: [], missing: [], references: new Map(), computed: new Set(), errors: [], warnings: [], elapsedMs: 0, maxSliceMs: 0, configuration: '' };
  const names = new Map<string, string | null>();
  const possible = new Map<string, Set<string>>();
  const parser = reader(options.signal);
  let changed = false;
  const stops = (['create', 'modify', 'delete', 'rename', 'loaded'] as const).map((event) => app.vault.on(event, () => { changed = true; }));
  const buffers = app.workspace?.leaves().map((leaf) => ({ leaf, editor: leaf.editor, doc: leaf.editor?.cm.state.doc })) ?? [];
  let slice = performance.now();
  const pause = async (force = false) => {
    options.signal?.throwIfAborted();
    const duration = performance.now() - slice;
    result.maxSliceMs = Math.max(result.maxSliceMs, duration);
    if (force || duration >= 4) { await yieldTask(); slice = performance.now(); }
  };
  const reference = (value: string, source: string) => {
    const target = localTarget(value);
    if (!target) return;
    let resolved = false;
    for (const candidate of target === value ? [target] : [value, target]) {
      const path = app.metadata.resolve(candidate, source);
      if (path) resolved = true;
      if (!path || isMarkdown(path)) continue;
      let refs = result.references.get(path);
      if (!refs) result.references.set(path, refs = new Set());
      refs.add(source);
    }
    if (!resolved) {
      const path = names.get(basename(target).normalize('NFC').toLowerCase());
      if (path && path !== source) {
        let refs = possible.get(path);
        if (!refs) possible.set(path, refs = new Set());
        refs.add(source);
      }
    }
  };
  const documents = app.workspace ? openDocs(app as App) : undefined;
  const read = async (path: string) => {
    const model = documents?.get(path);
    if (model && !model.disposed) {
      await model.loaded;
      if (model.loadError) throw new Error('The open note could not be read.');
      return model.doc.toString();
    }
    return app.vault.read(path);
  };
  try {
    await indexReady(app, options.signal);
    result.configuration = await configurationStamp(app, options.signal);
    const entries: VaultEntry[] = [];
    const sources: { path: string; kind: Parameters<typeof sourceReferences>[1] }[] = [];
    slice = performance.now();
    for (const entry of app.vault.all()) {
      if (!entry.isFolder) {
        entries.push(entry);
        const name = entry.name.normalize('NFC').toLowerCase();
        names.set(name, names.has(name) ? null : entry.path);
        if (isMarkdown(entry.path)) sources.push({ path: entry.path, kind: 'markdown' });
        else if (entry.ext === 'canvas') sources.push({ path: entry.path, kind: 'canvas' });
        else if (['base', 'database', 'db', 'json', 'yaml', 'yml'].includes(entry.ext)) sources.push({ path: entry.path, kind: 'database' });
      }
      await pause();
    }
    const configFolders = ['.tessera'];
    while (configFolders.length) {
      const folder = configFolders.pop()!;
      try {
        const children = await app.vault.fs.list(folder);
        slice = performance.now();
        for (const e of children) {
          if (e.stat.type === 'folder') configFolders.push(e.path);
          else if (/\.css$/i.test(e.path)) sources.push({ path: e.path, kind: 'css' });
          await pause(true);
        }
      } catch {
        if (await app.vault.fs.stat(folder)) result.errors.push(`Could not read ${folder}`);
      }
    }
    let texts: PromiseSettledResult<string>[] = [];
    for (let i = 0; i < sources.length; i++) {
      options.signal?.throwIfAborted();
      if (i % READ_AHEAD === 0) texts = await Promise.allSettled(sources.slice(i, i + READ_AHEAD).map(({ path }) => read(path)));
      const { path, kind } = sources[i];
      slice = performance.now();
      const cache = kind === 'markdown' ? app.metadata.getCache(path) : undefined;
      if (cache) {
        for (const ref of [...cache.links, ...cache.embeds]) {
          reference(ref.path, path);
          await pause();
        }
        for (const value of strings(cache.frontmatter)) { reference(value, path); await pause(); }
        for (const ref of cache.embeds) {
          const target = localTarget(ref.path);
          if (target && !app.metadata.resolve(ref.path, path) && !app.metadata.resolve(target, path)) result.missing.push({ source: path, target: ref.path, line: ref.pos.line, from: ref.pos.start, to: ref.pos.end });
          await pause();
        }
      }
      await pause(true);
      try {
        const got = texts[i % READ_AHEAD];
        if (got.status === 'rejected') throw got.reason;
        const text = got.value;
        const refs = await parser.read(text, kind);
        slice = performance.now();
        if (refs.error) result.errors.push(`${path}: ${refs.error}`);
        if (refs.warning) result.warnings.push(`${path}: ${refs.warning}`);
        for (const value of refs.paths) { reference(value, path); await pause(); }
        if (refs.bases?.length) {
          await pause(true);
          const { databaseReferences } = await import('./databaseReferences');
          const duration = await databaseReferences(app, path, refs.bases, (value, from) => {
            const target = localTarget(value);
            const resolved = target && app.metadata.resolve(target, from);
            if (resolved) { result.computed.add(resolved); reference(resolved, path); }
          }, options.signal);
          result.maxSliceMs = Math.max(result.maxSliceMs, duration);
          slice = performance.now();
        }
      } catch (error) {
        options.signal?.throwIfAborted();
        result.errors.push(`Could not check ${path}: ${String(error)}`);
      }
      options.progress?.(i + 1, sources.length);
      await pause(true);
    }
    if (result.configuration !== await configurationStamp(app, options.signal)) result.errors.push('A theme or snippet changed during the scan. Refresh to check it again.');
    slice = performance.now();
    if (!result.errors.length) for (const entry of entries) {
      if (!excludedAttachment(app, entry.path) && !result.references.has(entry.path)) {
        const snapshot = { ...entry, stat: { ...entry.stat } };
        const sources = possible.get(entry.path);
        if (sources) result.possible.push({ entry: snapshot, sources: [...sources] });
        else result.unused.push(snapshot);
      }
      await pause();
    }
    if (changed || buffers.some(({ leaf, editor, doc }) => leaf.editor !== editor || leaf.editor?.cm.state.doc !== doc)) {
      result.errors.push('The vault changed during the scan. Refresh to check it again.');
      result.unused = [];
      result.possible = [];
    }
    result.elapsedMs = performance.now() - started;
    return result;
  } finally { parser.dispose(); stops.forEach((stop) => stop()); }
}
