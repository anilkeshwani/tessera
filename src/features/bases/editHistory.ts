import type { App } from '@/core/app';
import type { JournalEntry, Progress } from '@/features/panes/shared/bulk/engine';
import { getProp, setProp } from './values';
import { resolveBoardPath } from './boardPaths';

export type CellChange = { path: string; values: Record<string, unknown>; expected?: Record<string, unknown> };
export type ViewHistoryChange = { undo(): void | Promise<void>; redo(): void | Promise<void>; bytes?: number };
type HistoryEntry = { journal: JournalEntry[]; view?: ViewHistoryChange };
type WriteOptions = { finish?: () => ViewHistoryChange | undefined; progress?: (progress: Progress) => void };


const LIMIT = 100;
const MAX_BYTES = 8 * 1024 * 1024;

export function createEditHistory(app: App) {
  const past: HistoryEntry[] = [];
  const future: HistoryEntry[] = [];
  let queue = Promise.resolve();
  let disposed = false;
  const enqueue = (fn: () => Promise<void>) => {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  };
  const retain = (journal: JournalEntry[], view?: ViewHistoryChange) => {
    if (disposed || (!journal.length && !view)) return;
    future.length = 0;
    past.push({ journal, view });
    let bytes = 0;
    for (let i = past.length - 1; i >= 0; i--) {
      bytes += (past[i].view?.bytes ?? 0) + past[i].journal.reduce((n, e) => n + 2 * (e.before.length + e.after.length), 0);
      if (bytes > MAX_BYTES || past.length - i > LIMIT) {
        past.splice(0, i + 1);
        break;
      }
    }
  };
  const travel = (from: HistoryEntry[], to: HistoryEntry[], redo: boolean) => enqueue(async () => {
    const operation = from.at(-1);
    if (!operation) return;
    const { journal, view } = operation;
    if (!journal.length) {
      await (redo ? view?.redo() : view?.undo());
      if (!disposed) to.push(from.pop()!);
      return;
    }

    const { undo } = await import('@/features/panes/shared/bulk/engine');
    const paths = new Map(journal.map((e) => [e.path, resolveBoardPath(app, e.path) ?? e.path]));
    const entries = journal.map((e) => ({ ...e, path: paths.get(e.path)!, before: redo ? e.after : e.before, after: redo ? e.before : e.after }));
    const result = await undo(app, entries);
    const skipped = new Set(result.skipped);
    const refused = new Set(journal.filter((e) => skipped.has(paths.get(e.path)!)).map((e) => e.path));
    const restored = journal.filter((e) => !refused.has(e.path));
    if (disposed) return;
    if (!refused.size) {
      to.push(from.pop()!);
      await (redo ? view?.redo() : view?.undo());
    } else {
      if (restored.length) {
        from.pop();
        from.push({ journal: journal.filter((e) => refused.has(e.path)) });
        to.push({ journal: restored });
      }
      app.ui.notice(`Could not ${redo ? 'redo' : 'undo'}: ${refused.size} ${refused.size === 1 ? 'page has' : 'pages have'} changed since the edit`, { kind: 'error' });
    }
  });
  return {
    perform: (run: () => ViewHistoryChange | undefined | Promise<ViewHistoryChange | undefined>) =>
      disposed ? Promise.resolve() : enqueue(async () => { retain([], await run()); }),
    write: (changes: CellChange[], opts?: WriteOptions) => disposed ? Promise.resolve() : enqueue(async () => {
      if (!changes.length) {
        retain([], opts?.finish?.());
        return;
      }
      const [{ apply, BulkChanged }, { updateFrontmatter }] = await Promise.all([
        import('@/features/panes/shared/bulk/engine'), import('@/core/frontmatter'),
      ]);
      const values = new Map<string, Record<string, unknown>>();
      const expected = new Map<string, Record<string, unknown>>();
      for (const change of changes) {
        values.set(change.path, { ...values.get(change.path), ...change.values });
        if (change.expected) expected.set(change.path, change.expected);
      }
      const paths = [...values.keys()];
      const result = await apply(app, {
        title: 'Edit properties', action: 'Edit', done: 'Edited', undoLabel: 'Undo edit', unit: ['property', 'properties'], paths,
        transform: (text, path) => ({ text: updateFrontmatter(text, (fm) => {
          for (const [key, value] of Object.entries(expected.get(path) ?? {})) {
            if (JSON.stringify(getProp(fm, key)) !== JSON.stringify(value)) throw new BulkChanged('A page changed before it could be edited');
          }
          for (const [key, value] of Object.entries(values.get(path)!)) setProp(fm, key, value);
        }), count: 1 }),
      }, {
        items: paths.map((path) => ({ path, count: 1, before: '', after: '' })), total: paths.length, cache: new Map(), failed: [],
      }, opts?.progress ?? (() => {}), { cancelled: false });
      let view: ViewHistoryChange | undefined;
      try {
        if (!result.errors.length) view = opts?.finish?.();
      } finally {
        retain(result.journal, view);
      }
      if (result.errors.length) throw new Error(result.errors[0].error.message);
    }),
    undo: () => travel(past, future, false),
    redo: () => travel(future, past, true),
    dispose() { disposed = true; past.length = 0; future.length = 0; },
  };
}

export function historyKey(e: KeyboardEvent, history: { undo(): Promise<void>; redo(): Promise<void> }, app: App): boolean {
  if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || e.altKey) return false;
  if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return false;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return false;
  e.preventDefault();
  e.stopPropagation();
  void (key === 'y' || e.shiftKey ? history.redo() : history.undo()).catch((err: Error) => app.ui.notice(`Could not restore the edit: ${err.message}`, { kind: 'error' }));
  return true;
}
