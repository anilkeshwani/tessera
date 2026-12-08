import { batch, createSignal, onCleanup, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { dirname, joinPath } from '@/core/path';
import {
  columnLabel, createRows, emptyBase, evaluateBase, FILE_LABELS, parseBase, serializeBase,
  type BaseDefinition, type EvalResult, type ViewDef,
} from './engine';
import { newNoteDefaults } from './engine/filterModel';
import { createVaultSource } from './vaultSource';
import { propertyTypes } from '@/core/metadata/propertyTypes';
import { comparePaths, formatPath, parsePath } from '@/core/metadata/propertyPath';
import { editTessera, tesseraOptions, type TesseraViewOptions } from './viewOptions';
import { createEditHistory } from './editHistory';
import { createBoardEvaluation } from './boardEvaluation';
import { mapOrderPaths } from './boardOrder';
import { resolveBoardPath } from './boardPaths';
import { setProp } from './values';
import { fsErrorCode, isOfflineCode } from '@/core/remote/fsErrorCode';
import { whenRemoteConnects } from '@/core/remote/reconnect';
import { writeExpect } from '@/core/remote/writeExpect';

export interface BaseControllerOptions {
  app: App;
  /** Vault path of a `.base` file, read on every use so a rename is followed. Edits are written back to it. */
  path?: string | (() => string);
  /** Inline base text (a ```base block). Edits stay in memory. */
  source?: string;
  /** File that `this` refers to. */
  thisPath: () => string | null;
  /** View to show first, by name. */
  initialView?: string | null;
}

export interface BaseController {
  history: ReturnType<typeof createEditHistory>;
  def: Accessor<BaseDefinition>;
  viewIndex: Accessor<number>;
  view: Accessor<ViewDef | undefined>;
  result: Accessor<EvalResult | null>;
  /** Fatal problem: unreadable file or invalid YAML. */
  error: Accessor<string | null>;
  loading: Accessor<boolean>;
  /** False for invalid YAML, where writing would destroy the file. */
  writable: Accessor<boolean>;
  setViewIndex(i: number): void;
  /** Applies a change to a copy of the definition, re-evaluates and saves (debounced). */
  edit(mutate: (def: BaseDefinition) => void): void;
  /** Applies a change to the active view only. */
  editView(mutate: (view: ViewDef) => void): void;
  editOptions(index: number, mutate: (options: TesseraViewOptions) => void): void;
  refresh(): void;
  propertyType(name: string): string | undefined;
  /**
   * Creates a note that satisfies the view's simple filters where it can (folder, tags and equality
   * conditions), plus `props`. Returns its path, or null when creation failed.
   */
  createNote(props?: Record<string, unknown>, folder?: string): Promise<string | null>;
  /** Renames the `.base` file to `name` (without extension) in the same folder. */
  rename(name: string): Promise<void>;
  /** Current file path, or undefined for a code block. */
  currentPath(): string | undefined;
  /** Property ids available for columns, filters and sorting: file props, note props, formulas. */
  /** Every property a column can show. Nested paths ("note.author.name") name their `parent` path for grouping. */
  availableProperties(): { id: string; label: string; kind: 'file' | 'note' | 'formula'; parent?: string; depth?: number }[];
  readonly path?: string;
}

export const FILE_PROPERTIES = ['name', 'basename', 'path', 'folder', 'ext', 'size', 'ctime', 'mtime', 'tags', 'links', 'embeds', 'backlinks'];

function debounce(fn: () => void, ms: number): { run(): void; flush(): void; cancel(): void } {
  let t: ReturnType<typeof setTimeout> | null = null;
  return {
    run() {
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        t = null;
        fn();
      }, ms);
    },
    flush() {
      if (t) {
        clearTimeout(t);
        t = null;
        fn();
      }
    },
    cancel() {
      if (t) clearTimeout(t);
      t = null;
    },
  };
}

const activeWrites = new WeakMap<App, Map<string, Promise<void>>>();

/** Loads a base, keeps its result live against the metadata cache and writes view edits back. Call inside a component. */
export function createBaseController(opts: BaseControllerOptions): BaseController {
  const { app } = opts;
  const history = createEditHistory(app);
  onCleanup(history.dispose);
  const [def, setDef] = createSignal<BaseDefinition>(emptyBase(), { equals: false });
  const [viewIndex, setViewIndexRaw] = createSignal(0);
  const [result, setResult] = createSignal<EvalResult | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [writable, setWritable] = createSignal(true);
  let lastText = '';
  let disposed = false;
  let viewChosen = false;
  const pathOf = (): string | undefined => (typeof opts.path === 'function' ? opts.path() : opts.path);
  // A tab can change its path before cleanup flushes this database's pending save.
  let writePath = pathOf();

  let incremental: ReturnType<typeof createBoardEvaluation> = null;
  let dirtyRows = new Set<string>();
  let readsResolved = false;
  const evaluate = (useIncremental = false) => {
    if (disposed) return;
    const d = def();
    const source = createVaultSource(app, () => { readsResolved = true; });
    const ctx = { source, thisPath: opts.thisPath() };
    const dirty = dirtyRows;
    dirtyRows = new Set();
    try {
      if (useIncremental && incremental) {
        if (!dirty.size) return;
        const updated = incremental(dirty, ctx);
        if (updated) {
          setResult(updated);
          return;
        }
      }
      incremental = null;
      readsResolved = false;
      const idx = Math.min(viewIndex(), Math.max(0, d.views.length - 1));
      const rows = createRows(source);
      const next = evaluateBase(d, idx, rows, ctx);
      incremental = createBoardEvaluation(d, idx, next, ctx, rows);
      setResult(next);
    } catch (e) {
      incremental = null;
      setError(`Could not evaluate the database: ${(e as Error).message}`);
    }
  };
  const evalDebounced = debounce(() => evaluate(true), 200);
  const invalidate = () => {
    incremental = null;
    evalDebounced.run();
  };
  const rowChanged = (path: string) => {
    if (incremental) dirtyRows.add(path);
    evalDebounced.run();
  };

  let optionEdits: ((definition: BaseDefinition) => void)[] = [];
  let fullEdit = false;
  let saving = 0;
  let committedText: string | undefined;
  let conflictRetries = 0;
  let stopRetry: (() => void) | null = null;
  const write = debounce(() => {
    const path = writePath;
    if (!path || !writable()) return;
    const changes = optionEdits;
    const replace = fullEdit;
    optionEdits = [];
    fullEdit = false;
    const snapshot = def();
    const initial = lastText;
    const writes = activeWrites.get(app) ?? new Map<string, Promise<void>>();
    activeWrites.set(app, writes);
    saving++;
    const pending = (writes.get(path) ?? Promise.resolve()).then(async () => {
      const target = resolveBoardPath(app, path);
      const entry = target ? app.vault.get(target) : undefined;
      if (!target || !entry) throw new Error('The database was moved or deleted.');
      const current = await app.vault.read(target);
      const rebasing = current !== initial;
      let definition = snapshot;
      if (rebasing && current !== committedText) {
        if (replace) throw new Error('The database changed before it could be saved.');
        definition = readDefinition(current);
        if (fatalError(definition)) throw new Error('The database contains invalid YAML.');
        for (const change of changes) change(definition);
      }
      const text = serializeBase(definition, current);
      if (text !== current) {
        if (app.vault.get(target) !== entry) throw new Error('The database was moved or deleted.');
        await app.vault.modify(target, text, app.vault.fs.kind === 'remote' ? { expect: await writeExpect(current) } : undefined);
        committedText = text;
      }
      lastText = text;
      conflictRetries = 0;
      if (definition !== snapshot && !optionEdits.length && !fullEdit && def() === snapshot) load(text);
    }).catch(async (e: Error) => {
      // On a remote vault the edits stay queued: a conflict re-reads and rebases them at once, a lost connection when it returns.
      const code = app.vault.fs.kind === 'remote' ? fsErrorCode(e) : null;
      if (isOfflineCode(code) || (code === 'ECONFLICT' && conflictRetries < 3)) {
        optionEdits = [...changes, ...optionEdits];
        fullEdit ||= replace;
        if (code === 'ECONFLICT') {
          conflictRetries++;
          write.run();
        } else {
          stopRetry?.();
          stopRetry = whenRemoteConnects(app, () => write.run());
        }
        return;
      }
      app.ui.notice(`Could not save the database: ${e.message}`, { kind: 'error' });
      if (disposed || saving !== 1 || optionEdits.length || fullEdit) return;
      const target = resolveBoardPath(app, path);
      const actual = target ? await app.vault.read(target).catch(() => undefined) : undefined;
      if (actual !== undefined && !optionEdits.length && !fullEdit) load(actual);
    }).finally(() => { saving--; });
    writes.set(path, pending);
    void pending.then(() => { if (writes.get(path) === pending) writes.delete(path); });
  }, 400);

  let pathChanges = new Map<string, string | null>();
  const tidyOrders = (def: BaseDefinition, map: (path: string) => string | null): BaseDefinition => {
    let changed = false;
    const views = def.views.map((view) => {
      const board = tesseraOptions(view).board;
      if (!board?.cardOrder) return view;
      const cardOrder = mapOrderPaths(board.cardOrder, map);
      if (cardOrder === board.cardOrder) return view;
      changed = true;
      const next = { ...view, tessera: { ...tesseraOptions(view) } };
      editTessera(next, (t) => { t.board = { ...board, cardOrder }; });
      return next;
    });
    return changed ? { ...def, views } : def;
  };
  const syncPaths = () => {
    if (!pathChanges.size || disposed || !writable()) return;
    const changes = pathChanges;
    pathChanges = new Map();
    const current = def();
    const next = tidyOrders(current, (path) => {
      const seen = new Set<string>();
      while (changes.has(path) && !seen.has(path)) {
        seen.add(path);
        const replacement = changes.get(path);
        if (!replacement) return null;
        path = replacement;
      }
      return path;
    });
    if (next !== current) setDef(next);
  };
  const trackPath = (path: string, replacement: string | null) => {
    if (!def().views.some((view) => tesseraOptions(view).board?.cardOrder)) return;
    if (!pathChanges.size) queueMicrotask(syncPaths);
    pathChanges.set(path, replacement);
  };

  const fatalError = (parsed: BaseDefinition) => parsed.errors.find((e) => e.startsWith('Invalid YAML') || e.startsWith('A database file must be'));
  const readDefinition = (text: string) => {
    const parsed = parseBase(text);
    return fatalError(parsed) ? parsed : tidyOrders(parsed, (path) => resolveBoardPath(app, path));
  };
  const load = (text: string) => {
    if (disposed) return;
    lastText = text;
    const parsed = readDefinition(text);
    const fatal = fatalError(parsed);
    batch(() => {
      setDef(parsed);
      setWritable(!fatal);
      setError(fatal ?? null);
      if (!viewChosen) {
        const i = opts.initialView ? parsed.views.findIndex((v) => v.name === opts.initialView) : 0;
        setViewIndexRaw(Math.max(0, i));
        viewChosen = true;
      }
      setLoading(false);
    });
    evaluate();
  };

  if (opts.source !== undefined) load(opts.source);
  else if (pathOf()) {
    const path = pathOf()!;
    app.vault
      .read(path)
      .then(load)
      .catch((e: Error) => {
        setError(`Could not read ${path}: ${e.message}`);
        setLoading(false);
      });
    const off = app.vault.on('modify', (entry) => {
      if (entry.path !== pathOf()) return;
      app.vault.read(entry.path).then((t) => {
        if (t !== lastText && !disposed && !optionEdits.length && !fullEdit && !saving) load(t);
      });
    });
    onCleanup(off);
  }

  const offs = [
    app.metadata.on('changed', rowChanged),
    app.metadata.on('deleted', rowChanged),
    app.metadata.on('resolved', () => {
      if (!incremental || readsResolved) invalidate();
    }),
    app.vault.on('create', invalidate),
    app.vault.on('modify', (entry) => { if (incremental && entry.ext !== 'md' && entry.path !== pathOf()) rowChanged(entry.path); }),
    app.vault.on('delete', (entry) => {
      trackPath(entry.path, null);
      invalidate();
    }),
    app.vault.on('rename', (entry, oldPath) => {
      if (writePath === oldPath) writePath = entry.path;
      trackPath(oldPath, entry.path);
      invalidate();
    }),
    propertyTypes(app).subscribe(invalidate),
  ];
  onCleanup(() => {
    syncPaths();
    disposed = true;
    offs.forEach((o) => o());
    evalDebounced.cancel();
    write.flush();
  });

  const edit = (mutate: (d: BaseDefinition) => void) => {
    if (!writable()) return;
    writePath = pathOf();
    const next = structuredClone(def());
    mutate(next);
    fullEdit = true;
    setDef(next);
    evaluate();
    write.run();
  };

  const controller: BaseController = {
    history,
    def,
    viewIndex,
    view: () => def().views[Math.min(viewIndex(), def().views.length - 1)],
    result,
    error,
    loading,
    writable,
    get path() {
      return pathOf();
    },
    currentPath: pathOf,
    setViewIndex(i) {
      setViewIndexRaw(i);
      viewChosen = true;
      evaluate();
    },
    edit,
    editView(mutate) {
      const i = Math.min(viewIndex(), def().views.length - 1);
      edit((d) => {
        if (d.views[i]) mutate(d.views[i]);
      });
    },
    editOptions(index, mutate) {
      if (!writable() || disposed) return;
      syncPaths();
      const current = def();
      if (!current.views[index]) return;
      const { name, type } = current.views[index];
      const change = (definition: BaseDefinition) => {
        const position = definition.views.findIndex((view) => view.name === name && view.type === type);
        if (position < 0) throw new Error('The edited view no longer exists.');
        const old = definition.views[position];
        const view = { ...old, tessera: { ...tesseraOptions(old) } };
        editTessera(view, mutate);
        definition.views[position] = view;
      };
      const next = { ...current, views: [...current.views] };
      change(next);
      if (pathOf()) optionEdits.push(change);
      setDef(next);
      write.run();
    },
    refresh: evaluate,
    propertyType: (name) => propertyTypes(app).get(name) ?? app.metadata.propertyNames().get(name)?.type ?? app.metadata.propertyPaths?.().get(name)?.type,
    availableProperties() {
      const out: { id: string; label: string; kind: 'file' | 'note' | 'formula'; parent?: string; depth?: number }[] = FILE_PROPERTIES.map((n) => ({ id: `file.${n}`, label: FILE_LABELS[n] ?? `file.${n}`, kind: 'file' }));
      const notes = [...app.metadata.propertyNames().keys()].sort((a, b) => a.localeCompare(b));
      // Nested paths follow their top-level property, depth first, so a picker can indent them under it.
      const nested = new Map<string, string[]>();
      for (const p of app.metadata.propertyPaths?.().keys() ?? []) {
        const top = parsePath(p)[0].toLowerCase();
        let list = nested.get(top);
        if (!list) nested.set(top, (list = []));
        list.push(p);
      }
      for (const n of notes) {
        out.push({ id: `note.${n}`, label: n, kind: 'note' });
        for (const p of (nested.get(n.toLowerCase()) ?? []).sort(comparePaths)) {
          const segs = parsePath(p);
          out.push({ id: `note.${p}`, label: p, kind: 'note', parent: `note.${formatPath(segs.slice(0, -1))}`, depth: segs.length - 1 });
        }
      }
      for (const n of Object.keys(def().formulas)) out.push({ id: `formula.${n}`, label: columnLabel(def(), `formula.${n}`), kind: 'formula' });
      return out;
    },
    async createNote(extra, laneFolder) {
      const view = controller.view();
      const d = newNoteDefaults([def().filters, view?.filters]);
      const fm: Record<string, unknown> = { ...d.props, ...(extra ?? {}) };
      if (view?.type === 'calendar' && extra) {
        const nested = Object.keys(extra).filter((key) => key.includes('.'));
        if (nested.length) {
          const names = app.metadata.propertyNames();
          for (const key of nested) {
            if (names.has(key)) continue;
            delete fm[key];
            setProp(fm, key, extra[key]);
          }
        }
      }
      if (d.tags.length) fm.tags = [...new Set([...(Array.isArray(fm.tags) ? (fm.tags as string[]) : []), ...d.tags])];
      const folder = laneFolder ?? (d.folder !== undefined ? joinPath(d.folder) : app.files.newNoteFolder(opts.thisPath()));
      try {
        const entry = await app.files.createNote({ folder, properties: fm, template: tesseraOptions(view).template, sourcePath: opts.thisPath() });
        evaluate();
        return entry.path;
      } catch (e) {
        app.ui.notice(`Could not create the note: ${(e as Error).message}`, { kind: 'error' });
        return null;
      }
    },
    async rename(name) {
      const path = pathOf();
      const clean = name.trim().replace(/[\\/:]/g, '-');
      if (!path || !clean) return;
      const next = joinPath(dirname(path), `${clean}.base`);
      if (next === path) return;
      if (app.vault.get(next)) {
        app.ui.notice(`A file named "${clean}.base" already exists`, { kind: 'error' });
        return;
      }
      write.flush();
      try {
        await activeWrites.get(app)?.get(path);
        await app.files.rename(path, next);
      } catch (e) {
        app.ui.notice(`Could not rename the database: ${(e as Error).message}`, { kind: 'error' });
      }
    },
  };
  return controller;
}

