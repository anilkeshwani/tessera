import { scanText, type Guards, type Needle, type Occurrence, type Scan } from '@/core/replace/pattern';
import { diffEdits, remapDismissed, type Edit, type FileSnapshot } from '@/core/replace/plan';
import { yieldTask } from '@/core/yieldTask';
import { replacementFor, type ReplaceOptions } from '@/core/replace/substitute';
import type { ScanOutcome } from './regexScanner';

/**
 * The replace preview: for every note the search found, its text as the editor or the disk holds it
 * now, the hits the replace may change and the ones the user dismissed. Notes are read and scanned
 * in time slices off the typing path; a note that changes is read again and its dismissed hits are
 * carried over to the new text. When that fails the note is held back until the user includes it again.
 */

export interface Entry {
  path: string;
  text: string;
  occ: Occurrence[];
  left: { key: number; code: number; link: number };
  /** Indexes into `occ`. */
  dismissed: Set<number>;
  fileDismissed: boolean;
  /** The note changed in a way that lost a dismissed hit; held back until included again. */
  stale: boolean;
  /** The search and guards `occ` was found with. */
  spec: string;
  /** The regular expression ran over its time budget on this note; it has no hits and is left out. */
  slow: boolean;
}

export interface Totals {
  matches: number;
  notes: number;
  /** Chosen hits inside link targets. */
  links: number;
  left: { key: number; code: number; link: number };
  /** Dismissed hits plus the hits of dismissed notes. */
  dismissed: number;
  stale: number;
  /** Notes left out because the regular expression took too long on them. */
  slow: string[];
}

/** Reads notes as the bulk engine will: open notes from their editor document, the rest from disk, all with "\n" line breaks. */
export type ReadNotes = (paths: string[]) => Promise<(string | null)[]>;
/** Scans texts; a regex scanner answers 'timeout' for a note that ran over its budget. */
export type ScanNotes = (texts: string[], needle: Needle, guards: Guards) => Promise<ScanOutcome[]>;

const scanHere: ScanNotes = async (texts, needle, guards) => texts.map((t) => scanText(t, needle, guards));
const NO_HITS: Scan = { occ: [], left: { key: 0, code: 0, link: 0 } };

const SLICE_MS = 8;
const READ_BATCH = 32;

export class ReplaceModel {
  readonly entries = new Map<string, Entry>();
  /** Paths in the order the search listed them. */
  order: string[] = [];
  needle: Needle | null = null;
  guards: Guards = { skipCode: true, skipLinks: true };
  private spec = '';
  private options?: ReplaceOptions;
  private dirty = new Set<string>();
  private seq = 0;
  /** Paths still to be read for the current list. */
  pending = 0;
  unavailable = false;

  constructor(private read: ReadNotes, private onChange: () => void, private scanNotes: ScanNotes = scanHere) {}

  /** The note changed outside the preview; it is read again on the next refresh. */
  invalidate(path: string): void {
    this.dirty.add(path);
  }

  /** Stops a refresh in progress. */
  cancel(): void {
    this.seq++;
  }

  /**
   * Brings the preview up to date with the search's notes, `needle` and `guards`. A newer call
   * supersedes this one. Resolves false when superseded.
   */
  async refresh(paths: string[], needle: Needle | null, guards: Guards, options?: ReplaceOptions): Promise<boolean> {
    if (needle?.kind !== 'regex') this.unavailable = false;
    const my = ++this.seq;
    const spec = needle ? JSON.stringify([needle, guards, options]) : '';
    this.options = options;
    const specChanged = spec !== this.spec;
    this.spec = spec;
    this.needle = needle;
    this.guards = guards;
    if (specChanged || !this.order.length) this.order = paths;
    else {
      // The same search again (after a replace or an edit): notes keep their places so the list does not jump.
      const now = new Set(paths);
      const kept = this.order.filter((p) => now.has(p));
      const had = new Set(kept);
      this.order = [...kept, ...paths.filter((p) => !had.has(p))];
    }
    if (specChanged) {
      const keep = new Set(paths);
      for (const p of this.entries.keys()) if (!keep.has(p)) this.entries.delete(p);
    }
    if (!needle) {
      this.pending = 0;
      this.onChange();
      return true;
    }
    let start = performance.now();
    let lastPaint = start;
    const todo: string[] = [];
    const cached: Entry[] = [];
    for (const p of this.order) {
      const e = this.entries.get(p);
      if (!e || this.dirty.has(p)) todo.push(p);
      else if (e.spec !== spec) cached.push(e);
    }
    this.pending = todo.length + cached.length;
    this.onChange();
    const paint = (left: number) => {
      this.pending = left;
      // Repaint the list a few times a second while a large vault streams in.
      if (performance.now() - lastPaint > 120 || !left) {
        lastPaint = performance.now();
        this.onChange();
      }
    };
    // Notes already read, under a new search or new guards.
    for (let b = 0; b < cached.length; b += READ_BATCH) {
      const batch = cached.slice(b, b + READ_BATCH);
      const scans = await this.scanSliced(batch.map((e) => e.text), needle, guards, () => my !== this.seq);
      if (!scans) return false;
      batch.forEach((e, k) => this.rescan(e, e.text, scans[k]));
      paint(todo.length + cached.length - b - batch.length);
    }
    for (let b = 0; b < todo.length; b += READ_BATCH) {
      const batch = todo.slice(b, b + READ_BATCH);
      for (const p of batch) this.dirty.delete(p);
      const texts = await this.read(batch);
      const scans = my === this.seq ? await this.scanSliced(texts.map((t) => t ?? ''), needle, guards, () => my !== this.seq) : null;
      if (!scans) {
        for (const p of batch) this.dirty.add(p);
        return false;
      }
      for (let k = 0; k < batch.length; k++) {
        const text = texts[k];
        if (text === null) {
          this.entries.delete(batch[k]);
          continue;
        }
        const e = this.entries.get(batch[k]);
        if (e && e.spec !== spec) this.rescan(e, text, scans[k]);
        else if (e) this.update(e, text, null, scans[k]);
        else {
          const sc = scans[k];
          const s = typeof sc === 'string' ? NO_HITS : sc;
          this.entries.set(batch[k], { path: batch[k], text, occ: s.occ, left: s.left, dismissed: new Set(), fileDismissed: false, stale: false, spec, slow: sc === 'timeout' });
        }
      }
      paint(Math.max(0, todo.length - b - batch.length));
      if (performance.now() - start > SLICE_MS) {
        await yieldTask();
        start = performance.now();
      }
    }
    this.pending = 0;
    this.onChange();
    return true;
  }

  /**
   * Scans `texts` for the current search. Words are scanned here in time slices; regexes go to the
   * scanner. Returns null when `stale()` turns true (a newer refresh started).
   */
  private async scanSliced(texts: string[], needle: Needle, guards: Guards, stale: () => boolean): Promise<ScanOutcome[] | null> {
    const options = this.options;
    const changes = (scan: ScanOutcome, text: string): ScanOutcome => typeof scan === 'string' || !options ? scan : { ...scan, occ: scan.occ.filter((o) => replacementFor(needle, text, o, options) !== text.slice(o.start, o.end)) };
    if (needle.kind === 'regex') {
      const out = await this.scanNotes(texts, needle, guards);
      if (!stale()) this.unavailable = out.includes('unavailable');
      return stale() || out.includes('cancelled') ? null : out.map((scan, i) => changes(scan, texts[i]));
    }
    const out: ScanOutcome[] = [];
    let start = performance.now();
    for (const t of texts) {
      out.push(changes(scanText(t, needle, guards), t));
      if (performance.now() - start > SLICE_MS) {
        await yieldTask();
        if (stale()) return null;
        start = performance.now();
      }
    }
    return stale() ? null : out;
  }

  /** Finds the hits of `e` under the current search. A new search starts a new set of choices. */
  private rescan(e: Entry, text: string, sc: ScanOutcome): void {
    const s = typeof sc === 'string' ? NO_HITS : sc;
    e.slow = sc === 'timeout';
    e.text = text;
    e.occ = s.occ;
    e.left = s.left;
    if (e.spec !== this.spec) {
      e.spec = this.spec;
      e.dismissed = new Set();
      e.fileDismissed = false;
      e.stale = false;
    }
  }

  /** Moves `e` to `text`, carrying its dismissed hits through `edits` (computed from the texts when null). */
  update(e: Entry, text: string, edits: Edit[] | null, sc: ScanOutcome): void {
    if (text === e.text && !e.slow) return;
    const oldOcc = e.occ;
    const changes = edits ?? diffEdits(e.text, text);
    const s = typeof sc === 'string' ? NO_HITS : sc;
    e.slow = sc === 'timeout';
    e.text = text;
    e.occ = s.occ;
    e.left = s.left;
    const r = remapDismissed(oldOcc, e.dismissed, changes, e.occ);
    e.dismissed = r.dismissed;
    if (r.lost) e.stale = true;
  }

  /** Hit indexes of `e` the replace would change. */
  active(e: Entry): number[] {
    if (e.fileDismissed || e.stale) return [];
    const out: number[] = [];
    for (let i = 0; i < e.occ.length; i++) if (!e.dismissed.has(i)) out.push(i);
    return out;
  }

  /** Listed entries in search order. */
  listed(): Entry[] {
    const out: Entry[] = [];
    for (const p of this.order) {
      const e = this.entries.get(p);
      if (e && !e.fileDismissed && (e.stale || e.occ.length > e.dismissed.size)) out.push(e);
    }
    return out;
  }

  totals(): Totals {
    const t: Totals = { matches: 0, notes: 0, links: 0, left: { key: 0, code: 0, link: 0 }, dismissed: 0, stale: 0, slow: [] };
    for (const p of this.order) {
      const e = this.entries.get(p);
      if (!e) continue;
      if (e.slow) t.slow.push(p);
      t.left.key += e.left.key;
      t.left.code += e.left.code;
      t.left.link += e.left.link;
      if (e.stale) {
        t.stale++;
        continue;
      }
      if (e.fileDismissed) {
        t.dismissed += e.occ.length;
        continue;
      }
      t.dismissed += e.dismissed.size;
      const n = e.occ.length - e.dismissed.size;
      if (n > 0) {
        t.notes++;
        t.matches += n;
        for (let i = 0; i < e.occ.length; i++) if (e.occ[i].link && !e.dismissed.has(i)) t.links++;
      }
    }
    return t;
  }

  dismissMatch(path: string, index: number): void {
    this.entries.get(path)?.dismissed.add(index);
    this.onChange();
  }

  dismissFile(path: string): void {
    const e = this.entries.get(path);
    if (e) e.fileDismissed = true;
    this.onChange();
  }

  /** Brings every dismissed hit and note back, and includes notes held back after a change. */
  restoreAll(): void {
    for (const e of this.entries.values()) {
      e.dismissed.clear();
      e.fileDismissed = false;
      e.stale = false;
    }
    this.onChange();
  }

  /** Includes a held-back note again, with every hit it has now. */
  include(path: string): void {
    const e = this.entries.get(path);
    if (e) {
      e.stale = false;
      e.dismissed.clear();
    }
    this.onChange();
  }

  /**
   * What a run changes: every listed note with its chosen hits, one note, or one hit. Hits of a
   * note still being read are not part of it.
   */
  snapshot(only?: { path: string; index?: number }): Map<string, FileSnapshot> {
    const out = new Map<string, FileSnapshot>();
    const paths = only ? [only.path] : this.order;
    for (const p of paths) {
      const e = this.entries.get(p);
      if (!e) continue;
      const include = only?.index !== undefined ? (e.occ[only.index] && !e.dismissed.has(only.index) ? [only.index] : []) : this.active(e);
      if (include.length) out.set(p, { text: e.text, occ: e.occ, include });
    }
    return out;
  }

  /**
   * Takes the texts a run wrote ("\n" line breaks), so the list updates at once and dismissed hits
   * keep their place.
   */
  async afterRun(edits: Map<string, { from: string; edits: Edit[] }>, written: Map<string, string>): Promise<void> {
    const ready: [Entry, string, Edit[]][] = [];
    for (const [path, after] of written) {
      const e = this.entries.get(path);
      const run = edits.get(path);
      if (!e) continue;
      if (run && run.from === e.text && this.needle && e.spec === this.spec) ready.push([e, after, run.edits]);
      else this.invalidate(path);
    }
    if (ready.length && this.needle) {
      const spec = this.spec;
      const scans = await this.scanNotes(ready.map((r) => r[1]), this.needle, this.guards);
      ready.forEach(([e, after, run], k) => {
        if (spec === this.spec && e.spec === spec && scans[k] !== 'cancelled') this.update(e, after, run, scans[k]);
        else this.invalidate(e.path);
      });
    }
    this.onChange();
  }
}
