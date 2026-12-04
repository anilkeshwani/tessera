import { diffLines, splitLines } from '../sync/diff3';
import { scanText, type Guards, type Needle, type Occurrence } from './pattern';
import { replacementFor, type ReplaceOptions } from './substitute';

/** A replacement of text[from, to) by `insert`, in the coordinates of the text before any edit. */
export interface Edit {
  from: number;
  to: number;
  insert: string;
}

/** Applies sorted, non-overlapping edits. Throws on edits that overlap or run backward. */
export function applyEdits(text: string, edits: readonly Edit[]): string {
  if (!edits.length) return text;
  const parts: string[] = [];
  let at = 0;
  for (const e of edits) {
    if (e.from < at || e.to < e.from || e.to > text.length) throw new RangeError(`overlapping or invalid edit at ${e.from}`);
    parts.push(text.slice(at, e.from), e.insert);
    at = e.to;
  }
  parts.push(text.slice(at));
  return parts.join('');
}

/** The one edit that turns `a` into `b` (their common start and end kept), or null when equal. */
export function diffEdit(a: string, b: string): Edit | null {
  if (a === b) return null;
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { from: p, to: a.length - s, insert: b.slice(p, b.length - s) };
}

/**
 * Edits that turn `a` into `b`: one per changed run of lines, trimmed to the characters that differ,
 * so a hit on a line nobody touched keeps its place even when the note changed in several spots.
 */
export function diffEdits(a: string, b: string): Edit[] {
  if (a === b) return [];
  const A = splitLines(a);
  const B = splitLines(b);
  const offA = [0];
  for (const l of A) offA.push(offA[offA.length - 1] + l.length);
  const offB = [0];
  for (const l of B) offB.push(offB[offB.length - 1] + l.length);
  const out: Edit[] = [];
  for (const h of diffLines(A, B)) {
    const d = diffEdit(a.slice(offA[h.aStart], offA[h.aEnd]), b.slice(offB[h.bStart], offB[h.bEnd]));
    if (d) out.push({ from: offA[h.aStart] + d.from, to: offA[h.aStart] + d.to, insert: d.insert });
  }
  return out;
}

/**
 * Where [s, e) of the old text sits after `edits`, or null when an edit touches it. An insertion
 * exactly at either end leaves the range intact; one strictly inside does not.
 */
export function mapRange(edits: readonly Edit[], s: number, e: number): number | null {
  let delta = 0;
  for (const ed of edits) {
    if (ed.to <= s && !(ed.from === ed.to && ed.from === s && e === s)) {
      delta += ed.insert.length - (ed.to - ed.from);
      continue;
    }
    if (ed.from >= e) break;
    if (ed.from < e && ed.to > s) return null;
    if (ed.from === ed.to && ed.from > s && ed.from < e) return null;
  }
  return s + delta;
}

/** A note as the preview showed it: the text that was searched, its hits and the ones chosen for replacing. */
export interface FileSnapshot {
  text: string;
  occ: Occurrence[];
  /** Indexes into `occ`, ascending. */
  include: number[];
}

export type FileOutcome = { ok: true; text: string; count: number; edits: Edit[] } | { ok: false; reason: 'changed' };

/** True when sorted `edits` neither overlap nor repeat a range. */
export function disjoint(edits: readonly Edit[]): boolean {
  for (let i = 1; i < edits.length; i++) if (edits[i].from < edits[i - 1].to || (edits[i].from === edits[i - 1].from && edits[i].to === edits[i - 1].to)) return false;
  return true;
}

/**
 * Replaces the chosen hits in `current`, the note as it is right before writing. Each chosen hit is
 * carried from the previewed text through any change made since and must still be a hit of the
 * search at the same place, with the same text, under the same guards. When one is not, nothing is
 * replaced and the note is reported as changed. Hits that appeared since the preview stay untouched.
 * Both texts use "\n" line breaks. `fresh` is the scan of `current` when the caller already has it.
 */
export function replaceInText(current: string, snap: FileSnapshot, needle: Needle, guards: Guards, opts: ReplaceOptions, fresh: readonly Occurrence[] = scanText(current, needle, guards).occ): FileOutcome {
  const since = diffEdits(snap.text, current);
  const byStart = new Map<number, Occurrence>();
  for (const o of fresh) byStart.set(o.start, o);
  const edits: Edit[] = [];
  for (const i of snap.include) {
    const old = snap.occ[i];
    if (!old) return { ok: false, reason: 'changed' };
    const at = mapRange(since, old.start, old.end);
    if (at === null) return { ok: false, reason: 'changed' };
    const now = byStart.get(at);
    if (!now || now.end - now.start !== old.end - old.start || current.slice(now.start, now.end) !== snap.text.slice(old.start, old.end)) {
      return { ok: false, reason: 'changed' };
    }
    edits.push({ from: now.start, to: now.end, insert: replacementFor(needle, current, now, opts) });
  }
  edits.sort((a, b) => a.from - b.from);
  // Two chosen hits that map onto the same or overlapping source text would write the replacement twice.
  if (!disjoint(edits)) return { ok: false, reason: 'changed' };
  return { ok: true, text: applyEdits(current, edits), count: edits.length, edits };
}

/**
 * Carries dismissed hits across a change of the note: `edits` turn `oldText` into the new text,
 * `fresh` are the hits found in the new text. Returns the dismissed indexes in `fresh`, and `lost`
 * when a dismissed hit could not be found again (an edit touched it).
 */
export function remapDismissed(
  oldOcc: readonly Occurrence[], dismissed: ReadonlySet<number>, edits: readonly Edit[], fresh: readonly Occurrence[],
): { dismissed: Set<number>; lost: boolean } {
  const out = new Set<number>();
  if (!dismissed.size) return { dismissed: out, lost: false };
  const byStart = new Map<number, number>();
  fresh.forEach((o, i) => byStart.set(o.start, i));
  let lost = false;
  for (const i of dismissed) {
    const o = oldOcc[i];
    if (!o) continue;
    const at = mapRange(edits, o.start, o.end);
    const j = at === null ? undefined : byStart.get(at);
    if (j === undefined || fresh[j].end - fresh[j].start !== o.end - o.start) lost = true;
    else out.add(j);
  }
  return { dismissed: out, lost };
}
