import { batch, createSignal, onCleanup, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import { stringifyFrontmatter } from '@/core/frontmatter';
import { joinPath } from '@/core/path';
import {
  createRows, emptyBase, evaluateBase, parseBase, serializeBase,
  type BaseDefinition, type EvalResult, type ViewDef,
} from './engine';
import { newNoteDefaults } from './engine/filterModel';
import { createVaultSource } from './vaultSource';
import { propertyTypes } from '@/core/metadata/propertyTypes';

export interface BaseControllerOptions {
  app: App;
  /** Vault path of a `.base` file. Edits are written back to it. */
  path?: string;
  /** Inline base text (a ```base block). Edits stay in memory. */
  source?: string;
  /** File that `this` refers to. */
  thisPath: () => string | null;
  /** View to show first, by name. */
  initialView?: string | null;
}

export interface BaseController {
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
  refresh(): void;
  propertyType(name: string): string | undefined;
  createNote(): Promise<void>;
  /** Property ids available for columns, filters and sorting: file props, note props, formulas. */
  availableProperties(): { id: string; label: string; kind: 'file' | 'note' | 'formula' }[];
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

/** Loads a base, keeps its result live against the metadata cache and writes view edits back. Call inside a component. */
export function createBaseController(opts: BaseControllerOptions): BaseController {
  const { app } = opts;
  const [def, setDef] = createSignal<BaseDefinition>(emptyBase(), { equals: false });
  const [viewIndex, setViewIndexRaw] = createSignal(0);
  const [result, setResult] = createSignal<EvalResult | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [writable, setWritable] = createSignal(true);
  let lastText = '';
  let disposed = false;
  let viewChosen = false;

  const evaluate = () => {
    if (disposed) return;
    const d = def();
    const source = createVaultSource(app);
    try {
      const idx = Math.min(viewIndex(), Math.max(0, d.views.length - 1));
      setResult(evaluateBase(d, idx, createRows(source), { source, thisPath: opts.thisPath() }));
    } catch (e) {
      setError(`Could not evaluate the base: ${(e as Error).message}`);
    }
  };
  const evalDebounced = debounce(evaluate, 200);

  const write = debounce(() => {
    if (!opts.path || !writable()) return;
    const text = serializeBase(def(), lastText);
    if (text === lastText) return;
    lastText = text;
    app.vault.modify(opts.path, text).catch((e: Error) => app.ui.notice(`Could not save the base: ${e.message}`, { kind: 'error' }));
  }, 400);

  const load = (text: string) => {
    lastText = text;
    const parsed = parseBase(text);
    const fatal = parsed.errors.find((e) => e.startsWith('Invalid YAML') || e.startsWith('A base must be'));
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
  else if (opts.path) {
    const path = opts.path;
    app.vault
      .read(path)
      .then(load)
      .catch((e: Error) => {
        setError(`Could not read ${path}: ${e.message}`);
        setLoading(false);
      });
    const off = app.vault.on('modify', (entry) => {
      if (entry.path !== path) return;
      app.vault.read(path).then((t) => {
        if (t !== lastText && !disposed) load(t);
      });
    });
    onCleanup(off);
  }

  const offs = [
    app.metadata.on('changed', () => evalDebounced.run()),
    app.metadata.on('deleted', () => evalDebounced.run()),
    app.metadata.on('resolved', () => evalDebounced.run()),
    app.vault.on('create', () => evalDebounced.run()),
    app.vault.on('delete', () => evalDebounced.run()),
    app.vault.on('rename', () => evalDebounced.run()),
    propertyTypes(app).subscribe(() => evalDebounced.run()),
  ];
  onCleanup(() => {
    disposed = true;
    offs.forEach((o) => o());
    evalDebounced.cancel();
    write.flush();
  });

  const edit = (mutate: (d: BaseDefinition) => void) => {
    if (!writable()) return;
    const next = structuredClone(def());
    mutate(next);
    setDef(next);
    evaluate();
    write.run();
  };

  const controller: BaseController = {
    def,
    viewIndex,
    view: () => def().views[Math.min(viewIndex(), def().views.length - 1)],
    result,
    error,
    loading,
    writable,
    path: opts.path,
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
    refresh: evaluate,
    propertyType: (name) => propertyTypes(app).get(name) ?? app.metadata.propertyNames().get(name)?.type,
    availableProperties() {
      const out: { id: string; label: string; kind: 'file' | 'note' | 'formula' }[] = FILE_PROPERTIES.map((n) => ({ id: `file.${n}`, label: `file.${n}`, kind: 'file' }));
      const notes = [...app.metadata.propertyNames().keys()].sort((a, b) => a.localeCompare(b));
      for (const n of notes) out.push({ id: `note.${n}`, label: n, kind: 'note' });
      for (const n of Object.keys(def().formulas)) out.push({ id: `formula.${n}`, label: `formula.${n}`, kind: 'formula' });
      return out;
    },
    async createNote() {
      const view = controller.view();
      const d = newNoteDefaults([def().filters, view?.filters]);
      const fm: Record<string, unknown> = { ...d.props };
      if (d.tags.length) fm.tags = d.tags;
      const folder = d.folder !== undefined ? joinPath(d.folder) : app.files.newNoteFolder(opts.thisPath());
      try {
        const entry = await app.files.createNote({ folder, content: stringifyFrontmatter(fm), sourcePath: opts.thisPath() });
        evaluate();
        await app.workspace.openFile(entry.path);
      } catch (e) {
        app.ui.notice(`Could not create the note: ${(e as Error).message}`, { kind: 'error' });
      }
    },
  };
  return controller;
}
