import { createRoot, createSignal, type Accessor } from 'solid-js';
import type { App } from '@/core/app';
import type { JournalEntry } from '../shared/bulk/engine';

/**
 * The most recent replace in this window: what it did and, until it is undone or the next replace
 * runs, the journal that "Undo replace" restores from. Kept per App so closing the pane keeps it.
 */
export interface LastRun {
  /** "Replaced 132 matches in 18 notes". */
  message: string;
  /** Notes left as they were because they changed since the preview. */
  changed: string[];
  failed: { path: string; message: string }[];
  /** Notes renamed or deleted since the preview. */
  missing?: string[];
  /** Notes the regular expression took too long on. */
  slow?: string[];
  /** A later run that wrote nothing, so this run keeps its undo: the notes that run skipped. */
  followUp?: Skipped;
  /** Null once undone. */
  journal: JournalEntry[] | null;
  /** Set after an undo: what it restored and the notes it refused. */
  undone?: { restored: number; refused: string[] };
}

export type Skipped = Pick<LastRun, 'changed' | 'failed' | 'missing' | 'slow'>;

/** One sentence per kind of skipped note, for the banner. */
export function skippedLines(r: Skipped): string[] {
  const out: string[] = [];
  const n = (k: number) => plural(k, 'note', 'notes');
  if (r.changed.length) out.push(`${n(r.changed.length)} changed since the preview and kept as ${r.changed.length === 1 ? 'it is' : 'they are'}: ${noteList(r.changed)}.`);
  if (r.failed.length) out.push(`${n(r.failed.length)} could not be written: ${noteList(r.failed.map((f) => f.path))}.`);
  if (r.missing?.length) out.push(`${n(r.missing.length)} renamed or deleted since the preview: ${noteList(r.missing)}.`);
  if (r.slow?.length) out.push(`${n(r.slow.length)} skipped because the regular expression took too long: ${noteList(r.slow)}.`);
  return out;
}

export interface ReplaceRuns {
  last: Accessor<LastRun | null>;
  set(run: LastRun | null): void;
  /** A replace or an undo is writing notes. */
  busy: Accessor<boolean>;
  setBusy(v: boolean): void;
}

const stores = new WeakMap<App, ReplaceRuns>();

export function replaceRuns(app: App): ReplaceRuns {
  let s = stores.get(app);
  if (s) return s;
  s = createRoot(() => {
    const [last, set] = createSignal<LastRun | null>(null);
    const [busy, setBusy] = createSignal(false);
    return { last, set, busy, setBusy };
  });
  stores.set(app, s);
  return s;
}

export const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const name = (p: string) => p.replace(/^.*\//, '').replace(/\.md$/i, '');

/** "A, B and 3 more" for a short list of note names in a message. */
export function noteList(paths: string[], max = 3): string {
  const names = paths.slice(0, max).map(name);
  const rest = paths.length - names.length;
  if (rest > 0) return `${names.join(', ')} and ${plural(rest, 'more', 'more')}`;
  if (names.length < 2) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** True when a replace preview is on screen to show the result of a run. */
export function replacePaneShown(): boolean {
  const el = typeof document === 'undefined' ? null : document.querySelector('.rp');
  return !!el && el.getClientRects().length > 0;
}

/** Restores every note of the last run that has not changed since. */
export async function undoLastReplace(app: App): Promise<void> {
  const runs = replaceRuns(app);
  const run = runs.last();
  if (!run?.journal || runs.busy()) return;
  runs.setBusy(true);
  try {
    const { undoReplace } = await import('./runReplace');
    const r = await undoReplace(app, run.journal);
    runs.set({ ...run, journal: null, undone: r });
    // The replace pane's banner reports the undo; a notice is only for a pane that is not showing.
    if (replacePaneShown()) return;
    const restored = `Restored ${plural(r.restored, 'note', 'notes')}`;
    app.ui.notice(r.refused.length ? `${restored}. ${plural(r.refused.length, 'note', 'notes')} changed after the replace and kept their edits: ${noteList(r.refused)}` : restored, {
      kind: r.refused.length ? 'error' : 'info',
    });
  } finally {
    runs.setBusy(false);
  }
}
