import type { App } from '@/core/app';
import type { JournalEntry } from '@/features/panes/shared/bulk/engine';
import { setProp } from './values';

export type CellChange = { path: string; values: Record<string, unknown> };

const LIMIT = 100;
const MAX_BYTES = 8 * 1024 * 1024;

export function createEditHistory(app: App) {
  const past: JournalEntry[][] = [];
  const future: JournalEntry[][] = [];
  let queue = Promise.resolve();
  let disposed = false;
  const enqueue = (fn: () => Promise<void>) => {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  };
  const retain = (journal: JournalEntry[]) => {
    if (disposed || !journal.length) return;
    future.length = 0;
    past.push(journal);
    let bytes = 0;
    for (let i = past.length - 1; i >= 0; i--) {
      bytes += past[i].reduce((n, e) => n + 2 * (e.before.length + e.after.length), 0);
      if (bytes > MAX_BYTES || past.length - i > LIMIT) {
        past.splice(0, i + 1);
        break;
      }
    }
  };
  const travel = (from: JournalEntry[][], to: JournalEntry[][], redo: boolean) => enqueue(async () => {
    const journal = from.at(-1);
    if (!journal) return;
    const { undo } = await import('@/features/panes/shared/bulk/engine');
    const entries = redo ? journal.map((e) => ({ ...e, before: e.after, after: e.before })) : journal;
    const result = await undo(app, entries);
    const refused = new Set(result.skipped);
    const restored = journal.filter((e) => !refused.has(e.path));
    if (disposed) return;
    if (restored.length) {
      from.pop();
      if (refused.size) from.push(journal.filter((e) => refused.has(e.path)));
      to.push(restored);
    }
    if (refused.size) app.ui.notice(`Could not ${redo ? 'redo' : 'undo'}: ${refused.size} ${refused.size === 1 ? 'page has' : 'pages have'} changed since the edit`, { kind: 'error' });
  });
  return {
    write: (changes: CellChange[]) => disposed ? Promise.resolve() : enqueue(async () => {
      const [{ apply }, { updateFrontmatter }] = await Promise.all([
        import('@/features/panes/shared/bulk/engine'), import('@/core/frontmatter'),
      ]);
      const values = new Map<string, Record<string, unknown>>();
      for (const change of changes) values.set(change.path, { ...values.get(change.path), ...change.values });
      const paths = [...values.keys()];
      const result = await apply(app, {
        title: 'Edit properties', action: 'Edit', done: 'Edited', undoLabel: 'Undo edit', unit: ['property', 'properties'], paths,
        transform: (text, path) => ({ text: updateFrontmatter(text, (fm) => {
          for (const [key, value] of Object.entries(values.get(path)!)) setProp(fm, key, value);
        }), count: 1 }),
      }, {
        items: paths.map((path) => ({ path, count: 1, before: '', after: '' })), total: paths.length, cache: new Map(), failed: [],
      }, () => {}, { cancelled: false });
      retain(result.journal);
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
