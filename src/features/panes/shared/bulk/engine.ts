import { ChangeSet } from '@codemirror/state';
import type { App } from '@/core/app';
import { openDocs } from '@/editor/doc/openDocs';
import { lineChanges } from '@/editor/doc/registry';
import { diffLines } from '@/core/sync/diff3';
import { yieldTask } from '@/core/yieldTask';

/**
 * Vault-wide edits with a preview, a cancellable apply and a one-step undo. A job is a pure text
 * transform plus the candidate files; the engine reads each note (open notes through their
 * editor document, so unsaved edits are kept), runs the transform in time slices that keep the
 * UI responsive on 10,000 notes, and journals every changed note's prior text.
 */

export interface TransformResult {
  text: string;
  /** Occurrences changed in this note. */
  count: number;
}

export interface BulkJob {
  /** Dialog title, e.g. 'Rename #work to #job'. */
  title: string;
  /** Apply button label, e.g. 'Rename tag'. */
  action: string;
  /** Present-tense summary for notices, e.g. 'Renamed #work to #job'. */
  done: string;
  /** Undo button text, e.g. 'Undo tag rename'. */
  undoLabel: string;
  /** "occurrence" or "property". */
  unit: [singular: string, plural: string];
  /** Files that may contain the target. Files that turn out unchanged drop out of the preview. */
  paths: string[];
  transform(text: string, path: string): TransformResult | null;
  /** Shown above the list, for example when a rename collides with an existing tag. */
  warning?: string;
  danger?: boolean;
  /** Runs after the notes changed (and again, reversed, through `revert` on undo). */
  afterApply?(): Promise<void> | void;
  revert?(): Promise<void> | void;
}

export interface PlanItem {
  path: string;
  count: number;
  before: string;
  after: string;
}

export interface Plan {
  items: PlanItem[];
  total: number;
  /** Source and result per changed note from the scan, reused at apply time when the note is unchanged. */
  cache: Map<string, { source: string; result: string }>;
  failed: string[];
}

export interface JournalEntry {
  path: string;
  before: string;
  after: string;
  /** Written through an open editor document: texts use "\n" line breaks. */
  viaDoc: boolean;
}

export interface Progress {
  done: number;
  total: number;
}

export interface Cancel {
  cancelled: boolean;
}

const SLICE_MS = 6;
const READ_BATCH = 24;
/** Notes read in one call and written concurrently; a cancel takes effect between batches. */
const APPLY_BATCH = 8;

// Nested timeouts are clamped to 4 ms, which over 1,250 batches adds seconds; a message-channel task is not.
const tick = yieldTask;

/** Yields to the event loop whenever the current slice has run longer than SLICE_MS. */
function slicer() {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < SLICE_MS) return;
    await tick();
    start = performance.now();
  };
}

/** Text of a note: the open editor's document (with "\n" breaks) when open, else the file. */
async function readNote(app: App, path: string): Promise<{ text: string; viaDoc: boolean } | null> {
  const model = openDocs(app)?.get(path);
  if (model && !model.disposed) {
    await model.loaded;
    if (!model.loadError) return { text: model.doc.toString(), viaDoc: true };
  }
  if (!app.vault.get(path)) return null;
  try {
    return { text: await app.vault.read(path), viaDoc: false };
  } catch {
    return null;
  }
}

/** The first changed run of lines between two texts, for the preview. */
export function snippet(a: string, b: string, max = 140): { before: string; after: string } {
  const A = a.split(/\r?\n/);
  const B = b.split(/\r?\n/);
  const h = diffLines(A, B)[0];
  if (!h) return { before: '(nothing)', after: '(nothing)' };
  const show = (lines: string[]) => {
    const s = lines.slice(0, 2).map((l) => l.trim()).join(' \u23ce ');
    return s.length > max ? s.slice(0, max - 1) + '\u2026' : s;
  };
  return { before: show(A.slice(h.aStart, h.aEnd)) || '(nothing)', after: show(B.slice(h.bStart, h.bEnd)) || '(removed)' };
}

/** Runs the transform over every candidate and collects the notes that would change. */
export async function scan(app: App, job: BulkJob, onProgress: (p: Progress) => void, cancel: Cancel): Promise<Plan | null> {
  const plan: Plan = { items: [], total: 0, cache: new Map(), failed: [] };
  const paths = job.paths;
  const pause = slicer();
  for (let b = 0; b < paths.length; b += READ_BATCH) {
    if (cancel.cancelled) return null;
    const batch = paths.slice(b, b + READ_BATCH);
    const texts = await Promise.all(batch.map((p) => readNote(app, p)));
    for (let k = 0; k < batch.length; k++) {
      const got = texts[k];
      if (!got) continue;
      let r: TransformResult | null = null;
      try {
        r = job.transform(got.text, batch[k]);
      } catch (err) {
        console.warn(`bulk edit skipped ${batch[k]}`, err);
        plan.failed.push(batch[k]);
      }
      if (r && r.count > 0 && r.text !== got.text) {
        plan.items.push({ path: batch[k], count: r.count, ...snippet(got.text, r.text) });
        plan.total += r.count;
        plan.cache.set(batch[k], { source: got.text, result: r.text });
      }
      await pause();
    }
    onProgress({ done: Math.min(b + READ_BATCH, paths.length), total: paths.length });
  }
  plan.items.sort((x, y) => x.path.localeCompare(y.path));
  return plan;
}

/**
 * Applies the plan in batches of APPLY_BATCH notes. Open notes change through their editor document;
 * closed notes through the vault. Stops between batches when cancelled; the journal covers what was applied.
 */
export async function apply(app: App, job: BulkJob, plan: Plan, onProgress: (p: Progress) => void, cancel: Cancel): Promise<{ journal: JournalEntry[]; failed: string[] }> {
  const journal: JournalEntry[] = [];
  const failed: string[] = [];
  const pause = slicer();
  const items = plan.items;
  const isOpen = (p: string) => {
    const m = openDocs(app)?.get(p);
    return !!m && !m.disposed;
  };
  for (let i = 0; i < items.length; i += APPLY_BATCH) {
    if (cancel.cancelled) break;
    const paths = items.slice(i, i + APPLY_BATCH).map((it) => it.path);
    const entries = new Map<string, JournalEntry | null | Error>();
    for (const path of paths.filter(isOpen)) entries.set(path, await applyOne(app, job, plan, path).catch(toError));
    const closed = paths.filter((p) => !isOpen(p) && app.vault.get(p));
    if (closed.length) {
      // Read from disk again right before writing, so an edit made since the scan is transformed rather than overwritten.
      const texts = await app.vault.fs.readTextMany(closed).catch(() => closed.map(() => null));
      await Promise.all(closed.map(async (path, k) => entries.set(path, await writeClosed(app, job, plan, path, texts[k]))));
    }
    for (const path of paths) {
      const r = entries.get(path);
      if (r instanceof Error) {
        console.error(`bulk edit failed for ${path}`, r);
        failed.push(path);
      } else if (r) journal.push(r);
    }
    onProgress({ done: Math.min(i + APPLY_BATCH, items.length), total: items.length });
    await pause();
  }
  if (journal.length) await job.afterApply?.();
  return { journal, failed };
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

async function writeClosed(app: App, job: BulkJob, plan: Plan, path: string, text: string | null): Promise<JournalEntry | null | Error> {
  if (text === null) return new Error(`could not read ${path}`);
  try {
    const after = transformed(job, plan, path, text);
    if (after === null) return null;
    await app.vault.modify(path, after);
    return { path, before: text, after, viaDoc: false };
  } catch (err) {
    return toError(err);
  }
}

function transformed(job: BulkJob, plan: Plan, path: string, text: string): string | null {
  const cached = plan.cache.get(path);
  if (cached && cached.source === text) return cached.result;
  const r = job.transform(text, path);
  return r && r.text !== text ? r.text : null;
}

async function applyOne(app: App, job: BulkJob, plan: Plan, path: string): Promise<JournalEntry | null> {
  const model = openDocs(app)?.get(path);
  if (model && !model.disposed) {
    await model.loaded;
    if (!model.loadError) {
      const before = model.doc.toString();
      const after = transformed(job, plan, path, before);
      if (after === null) return null;
      model.applyLocal(null, ChangeSet.of(lineChanges(before, after), model.doc.length));
      return { path, before, after, viaDoc: true };
    }
  }
  if (!app.vault.get(path)) return null;
  let entry: JournalEntry | null = null;
  const current = await app.vault.read(path);
  const after = transformed(job, plan, path, current);
  if (after === null) return null;
  await app.vault.process(path, (text) => {
    // The note changed between the read and the write: transform what is there now.
    const next = text === current ? after : transformed(job, plan, path, text) ?? text;
    entry = next === text ? null : { path, before: text, after: next, viaDoc: false };
    return next;
  });
  return entry;
}

const lf = (s: string) => s.replace(/\r\n/g, '\n');

/**
 * Restores every journaled note that still holds the text the edit wrote. Notes edited since are
 * left alone and counted as skipped.
 */
export async function undo(app: App, journal: JournalEntry[], job?: BulkJob): Promise<{ restored: number; skipped: string[] }> {
  let restored = 0;
  const skipped: string[] = [];
  const pause = slicer();
  for (const e of [...journal].reverse()) {
    try {
      const model = openDocs(app)?.get(e.path);
      if (model && !model.disposed && !model.loadError) {
        await model.loaded;
        const cur = model.doc.toString();
        if (cur !== lf(e.after)) {
          skipped.push(e.path);
          continue;
        }
        model.applyLocal(null, ChangeSet.of(lineChanges(cur, lf(e.before)), model.doc.length));
        restored++;
      } else if (app.vault.get(e.path)) {
        const cur = await app.vault.read(e.path);
        if (e.viaDoc ? lf(cur) !== e.after : cur !== e.after) {
          skipped.push(e.path);
          continue;
        }
        const before = e.viaDoc && cur.includes('\r\n') ? e.before.replace(/\n/g, '\r\n') : e.before;
        await app.vault.modify(e.path, before);
        restored++;
      } else skipped.push(e.path);
    } catch (err) {
      console.error(`undo failed for ${e.path}`, err);
      skipped.push(e.path);
    }
    await pause();
  }
  if (restored) await job?.revert?.();
  return { restored, skipped };
}
