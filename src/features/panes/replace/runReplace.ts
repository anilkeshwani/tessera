import type { App } from '@/core/app';
import { scanText, type Guards, type Needle, type Occurrence } from '@/core/replace/pattern';
import { applyEdits, replaceInText, type Edit, type FileSnapshot } from '@/core/replace/plan';
import { editsToSource, toLF } from '@/core/replace/eol';
import type { ReplaceOptions } from '@/core/replace/substitute';
import { apply, BulkChanged, BulkMissing, BulkSkip, undo, type BulkJob, type Cancel, type JournalEntry, type Plan, type Progress } from '../shared/bulk/engine';
import { REGEX_UNAVAILABLE, type RegexScanner } from './regexScanner';

/**
 * One replace run on top of the bulk edit engine: notes are read again right before writing, each
 * chosen hit is checked at its place in that text, closed notes are written atomically through the
 * vault, open notes change through their editor (so Cmd+Z there reverts it), and every changed
 * note's previous text is journaled for "Undo replace".
 */

export interface RunInput {
  needle: Needle;
  guards: Guards;
  opts: ReplaceOptions;
  /** Notes to change, in the order the preview lists them. Snapshots use "\n" line breaks. */
  files: Map<string, FileSnapshot>;
  /** Scans regex needles in a worker with a time budget per note. Without it they scan here. */
  scanner?: RegexScanner;
}

export interface RunReport {
  /** Matches replaced. */
  matches: number;
  /** Notes changed. */
  notes: number;
  /** Notes that changed since the preview in a way that moved or removed a chosen match: left as they are. */
  changed: string[];
  /** Notes that could not be read or written, with the reason. */
  failed: { path: string; message: string }[];
  /** Notes renamed or deleted since the preview. */
  missing: string[];
  /** Notes the regular expression took too long on: left as they are. */
  slow: string[];
  /** Notes whose chosen matches already read as their replacement. */
  unchanged: string[];
  /** Notes not reached because the run was cancelled. */
  notReached: string[];
  cancelled: boolean;
  journal: JournalEntry[];
  /** For each changed note: the text the run started from and the edits made to it, both with "\n" line breaks. */
  edits: Map<string, { from: string; edits: Edit[] }>;
}

class ChangedSincePreview extends BulkChanged {}
class TooSlow extends BulkSkip {}
class NotReached extends BulkSkip {}

function job(input: RunInput, done: RunReport['edits']): BulkJob {
  // Works on the "\n" form of the note, the preview's coordinates, and maps the edits back onto
  // the text as read, so "\r\n" notes keep their line endings.
  const replace = (text: string, path: string, fresh: Occurrence[] | null) => {
    const snap = input.files.get(path);
    if (!snap) return null;
    const t = toLF(text);
    const r = replaceInText(t.lf, snap, input.needle, input.guards, input.opts, fresh ?? undefined);
    if (!r.ok) throw new ChangedSincePreview(`${path} changed since the preview`);
    if (!r.count) return null;
    const out = applyEdits(text, editsToSource(t, r.edits));
    if (out === text) return null;
    done.set(path, { from: t.lf, edits: r.edits });
    return { text: out, count: r.count };
  };
  return {
    title: 'Replace',
    action: 'Replace',
    done: 'Replaced',
    undoLabel: 'Undo replace',
    unit: ['match', 'matches'],
    paths: [...input.files.keys()],
    throughEditor: true,
    transform: (text, path) => replace(text, path, null),
    async transformAsync(text, path) {
      if (!input.files.has(path)) return null;
      const lf = toLF(text).lf;
      if (input.needle.kind === 'term' || !input.scanner) return replace(text, path, scanText(lf, input.needle, input.guards).occ);
      const [s] = await input.scanner.scan([lf], input.needle, input.guards);
      if (s === 'timeout') throw new TooSlow(`${path}: the regular expression took too long`);
      if (s === 'cancelled') throw new NotReached(`${path} was not reached`);
      if (s === 'unavailable') throw new BulkSkip(REGEX_UNAVAILABLE);
      return replace(text, path, s.occ);
    },
  };
}

export async function runReplace(app: App, input: RunInput, onProgress: (p: Progress) => void, cancel: Cancel): Promise<RunReport> {
  const edits: RunReport['edits'] = new Map();
  const j = job(input, edits);
  const plan: Plan = { items: [], total: 0, cache: new Map(), failed: [] };
  for (const [path, snap] of input.files) {
    plan.items.push({ path, count: snap.include.length, before: '', after: '' });
    plan.total += snap.include.length;
  }
  const r = await apply(app, j, plan, onProgress, cancel);
  const changed: string[] = [];
  const failed: RunReport['failed'] = [];
  const missing: string[] = [];
  const slow: string[] = [];
  const notReached: string[] = [];
  const seen = new Set<string>();
  for (const { path, error } of r.errors) {
    seen.add(path);
    if (error instanceof BulkChanged) changed.push(path);
    else if (error instanceof BulkMissing) missing.push(path);
    else if (error instanceof TooSlow) slow.push(path);
    else if (error instanceof NotReached) notReached.push(path);
    else failed.push({ path, message: error.message || 'could not be written' });
  }
  for (const e of r.journal) seen.add(e.path);
  // Every chosen note gets an outcome: one the engine reached without a change kept its text.
  const unchanged: string[] = [];
  for (const path of r.reached) if (!seen.has(path)) unchanged.push(path);
  const reached = new Set(r.reached);
  for (const path of input.files.keys()) if (!reached.has(path)) notReached.push(path);
  let matches = 0;
  for (const e of r.journal) matches += edits.get(e.path)?.edits.length ?? 0;
  return { matches, notes: r.journal.length, changed, failed, missing, slow, unchanged, notReached, cancelled: cancel.cancelled, journal: r.journal, edits };
}

// Undo only needs the job to route open notes through their editor.
const UNDO_JOB: BulkJob = {
  title: 'Undo replace', action: 'Undo replace', done: 'Restored', undoLabel: '', unit: ['match', 'matches'], paths: [], transform: () => null, throughEditor: true,
};

/** Restores the notes of a run. A note edited after the run is left alone and listed in `refused`. */
export async function undoReplace(app: App, journal: JournalEntry[]): Promise<{ restored: number; refused: string[] }> {
  const r = await undo(app, journal, UNDO_JOB);
  return { restored: r.restored, refused: r.skipped };
}
