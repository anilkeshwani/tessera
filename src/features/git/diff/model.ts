import type { DiffHunk, DiffLine, FileDiff } from '@/core/git/patchTypes';

/** A character range [from, to) within one line. */
export type Range = [number, number];

/** Tokens are runs of word characters, runs of whitespace or single other characters. */
const TOKEN = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;

export function tokenize(s: string): string[] {
  return s.match(TOKEN) ?? [];
}

/** Largest token product the LCS table may use per line pair; beyond it the middle counts as changed. */
const MAX_CELLS = 40_000;
/** Lines that differ in more than this share of their characters are shown without emphasis, as delta does. */
const MAX_CHANGED_SHARE = 0.6;

export interface LineEmphasis {
  del: Range[];
  add: Range[];
  /** The lines differ only in whitespace. */
  wsOnly: boolean;
}

/**
 * Word-level difference between a removed and an added line: the character ranges that changed on
 * each side. Common prefix and suffix tokens are trimmed first; the middle uses an LCS table capped
 * at MAX_CELLS cells. Returns empty ranges when the lines share too little for emphasis to help.
 */
export function intraLine(a: string, b: string): LineEmphasis {
  if (a === b) return { del: [], add: [], wsOnly: false };
  if (a.replace(/\s+/g, '') === b.replace(/\s+/g, '')) return { del: [], add: [], wsOnly: true };
  const ta = tokenize(a);
  const tb = tokenize(b);
  let pre = 0;
  while (pre < ta.length && pre < tb.length && ta[pre] === tb[pre]) pre++;
  let suf = 0;
  while (suf < ta.length - pre && suf < tb.length - pre && ta[ta.length - 1 - suf] === tb[tb.length - 1 - suf]) suf++;
  const ma = ta.slice(pre, ta.length - suf);
  const mb = tb.slice(pre, tb.length - suf);
  // Which middle tokens are kept (true) on each side.
  const keepA = new Uint8Array(ma.length);
  const keepB = new Uint8Array(mb.length);
  if (ma.length && mb.length && ma.length * mb.length <= MAX_CELLS) lcs(ma, mb, keepA, keepB);
  const offs = (tokens: string[]) => {
    const out = new Int32Array(tokens.length + 1);
    for (let i = 0; i < tokens.length; i++) out[i + 1] = out[i] + tokens[i].length;
    return out;
  };
  const oa = offs(ta);
  const ob = offs(tb);
  const ranges = (keep: Uint8Array, o: Int32Array) => {
    const out: Range[] = [];
    for (let i = 0; i < keep.length; i++) {
      if (keep[i]) continue;
      const from = o[pre + i];
      const to = o[pre + i + 1];
      const last = out[out.length - 1];
      if (last && last[1] === from) last[1] = to;
      else out.push([from, to]);
    }
    return out;
  };
  const del = ranges(keepA, oa);
  const add = ranges(keepB, ob);
  const changed = (rs: Range[]) => rs.reduce((n, [f, t]) => n + t - f, 0);
  const share = (changed(del) + changed(add)) / Math.max(1, a.length + b.length);
  if (share > MAX_CHANGED_SHARE) return { del: [], add: [], wsOnly: false };
  return { del, add, wsOnly: false };
}

function lcs(a: string[], b: string[], keepA: Uint8Array, keepB: Uint8Array): void {
  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const t = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] = a[i] === b[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      keepA[i++] = 1;
      keepB[j++] = 1;
    } else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
    else j++;
  }
}

/** Token budget per hunk for intra-line work; pairs past it render without emphasis. */
const HUNK_BUDGET = 60_000;

/** A removed line paired with the added line that replaced it: indexes into `hunk.lines`. */
export interface Pair {
  del: number;
  add: number;
}

/** Pairs each run of removed lines with the run of added lines right after it, line by line. */
export function pairLines(lines: readonly DiffLine[]): Pair[] {
  const out: Pair[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== 'del') {
      i++;
      continue;
    }
    const d0 = i;
    while (i < lines.length && lines[i].kind === 'del') i++;
    const a0 = i;
    while (i < lines.length && lines[i].kind === 'add') i++;
    const n = Math.min(a0 - d0, i - a0);
    for (let k = 0; k < n; k++) out.push({ del: d0 + k, add: a0 + k });
  }
  return out;
}

/** Emphasis ranges and whitespace-only flags of a hunk, keyed by line index. */
export interface HunkEmphasis {
  ranges: Map<number, Range[]>;
  wsOnly: Set<number>;
}

export function hunkEmphasis(hunk: DiffHunk): HunkEmphasis {
  const ranges = new Map<number, Range[]>();
  const wsOnly = new Set<number>();
  let budget = HUNK_BUDGET;
  for (const p of pairLines(hunk.lines)) {
    const a = hunk.lines[p.del].text;
    const b = hunk.lines[p.add].text;
    budget -= a.length + b.length;
    if (budget < 0) break;
    const e = intraLine(a, b);
    if (e.wsOnly) {
      wsOnly.add(p.del);
      wsOnly.add(p.add);
    }
    if (e.del.length) ranges.set(p.del, e.del);
    if (e.add.length) ranges.set(p.add, e.add);
  }
  return { ranges, wsOnly };
}

/** One row of the side-by-side layout: indexes into `hunk.lines`, -1 for an empty cell. */
export interface SplitRow {
  left: number;
  right: number;
}

/**
 * Aligns a hunk for side-by-side display. Context lines fill both sides; a block of removed lines
 * and the added lines after it share rows, and the shorter side gets empty cells below it.
 */
export function alignSplit(lines: readonly DiffLine[]): SplitRow[] {
  const out: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const k = lines[i].kind;
    if (k === 'context') {
      out.push({ left: i, right: i });
      i++;
      continue;
    }
    const d0 = i;
    while (i < lines.length && lines[i].kind === 'del') i++;
    const a0 = i;
    while (i < lines.length && lines[i].kind === 'add') i++;
    const nd = a0 - d0;
    const na = i - a0;
    for (let r = 0; r < Math.max(nd, na); r++) out.push({ left: r < nd ? d0 + r : -1, right: r < na ? a0 + r : -1 });
  }
  return out;
}

export type Row =
  | { k: 'file'; f: number }
  | { k: 'hunk'; f: number; h: number }
  | { k: 'line'; f: number; h: number; l: number }
  | { k: 'split'; f: number; h: number; left: number; right: number }
  | { k: 'note'; f: number; text: string }
  | { k: 'gap'; f: number }
  /** The bottom edge of a hunk card, present only when hunks are set as cards. */
  | { k: 'end'; f: number; h: number }
  /** Between two hunk cards: how many unchanged lines lie between them. */
  | { k: 'sep'; f: number; n: number };

export type Layout = 'unified' | 'split';

export function displayPath(f: FileDiff): string {
  return f.newPath ?? f.oldPath ?? '';
}

/** Unchanged new-side lines between a hunk and the next one; 0 for the last hunk. A hunk with no new lines sits after line `newStart`. */
export function unchangedBetween(hunk: DiffHunk, next: DiffHunk | undefined): number {
  if (!next) return 0;
  const end = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart + hunk.newLines;
  const start = next.newLines === 0 ? next.newStart + 1 : next.newStart;
  return Math.max(0, start - end);
}

/** Flattens files into rows. Collapsed files keep only their header. */
export function buildRows(files: readonly FileDiff[], layout: Layout, collapsed: ReadonlySet<number>, cards = false): Row[] {
  const rows: Row[] = [];
  files.forEach((file, f) => {
    rows.push({ k: 'file', f });
    if (!collapsed.has(f)) {
      if (file.binary) rows.push({ k: 'note', f, text: 'Binary file changed. Its content is not shown.' });
      else if (!file.hunks.length) {
        const text = file.status === 'renamed' ? 'Renamed without changes' : file.oldMode !== file.newMode && file.oldMode && file.newMode ? `Mode changed from ${file.oldMode} to ${file.newMode}` : file.status === 'added' ? 'Empty file' : 'No changes to show';
        rows.push({ k: 'note', f, text });
      }
      file.hunks.forEach((hunk, h) => {
        rows.push({ k: 'hunk', f, h });
        if (layout === 'unified') for (let l = 0; l < hunk.lines.length; l++) rows.push({ k: 'line', f, h, l });
        else for (const r of alignSplit(hunk.lines)) rows.push({ k: 'split', f, h, left: r.left, right: r.right });
        if (cards) {
          rows.push({ k: 'end', f, h });
          const n = unchangedBetween(hunk, file.hunks[h + 1]);
          if (n > 0) rows.push({ k: 'sep', f, n });
        }
      });
    }
    rows.push({ k: 'gap', f });
  });
  return rows;
}

/** Row indexes where a block of changes starts, for next and previous change. */
export function changeStarts(rows: readonly Row[], files: readonly FileDiff[]): number[] {
  const out: number[] = [];
  let prevChanged = false;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    let changed = false;
    if (r.k === 'line') changed = files[r.f].hunks[r.h].lines[r.l].kind !== 'context';
    else if (r.k === 'split') {
      const lines = files[r.f].hunks[r.h].lines;
      changed = (r.left >= 0 && lines[r.left].kind !== 'context') || (r.right >= 0 && lines[r.right].kind !== 'context');
    }
    if (changed && !prevChanged) out.push(i);
    prevChanged = changed;
  }
  return out;
}

/** Language name for `LanguageDescription.matchFilename`, which handles extensions itself. */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}
