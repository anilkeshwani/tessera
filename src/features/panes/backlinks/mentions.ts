import { splitFrontmatter } from '@/core/frontmatterSplit';
import { foldBase, toOriginal } from '@/core/search/fold';

export interface Range {
  start: number;
  end: number;
}

export interface Mention {
  start: number;
  end: number;
  /** Zero-based line of `start`. */
  line: number;
  /** The text as written in the note. */
  matched: string;
  /** The name that matched (as given by the caller). */
  name: string;
}

/** Positions where a plain-text mention must not be linked: frontmatter, code, links and URLs. */
export function maskedRanges(text: string, extra: Range[] = []): Range[] {
  const out: Range[] = [...extra];
  const fm = splitFrontmatter(text);
  if (fm.yaml !== null) out.push({ start: 0, end: fm.bodyStart });

  // Fenced code blocks, line by line so an unclosed fence runs to the end.
  let pos = 0;
  let fence: { ch: string; len: number; start: number } | null = null;
  while (pos <= text.length) {
    let nl = text.indexOf('\n', pos);
    if (nl < 0) nl = text.length;
    const line = text.slice(pos, nl);
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (m) {
      if (!fence) fence = { ch: m[1][0], len: m[1].length, start: pos };
      else if (m[1][0] === fence.ch && m[1].length >= fence.len && /^ {0,3}[`~]+\s*$/.test(line)) {
        out.push({ start: fence.start, end: nl });
        fence = null;
      }
    }
    if (nl >= text.length) break;
    pos = nl + 1;
  }
  if (fence) out.push({ start: fence.start, end: text.length });

  const patterns = [
    /`+[^`\n]*`+/g, // inline code
    /!?\[\[[^\]\n]*\]\]/g, // wikilinks and embeds
    /!?\[[^\]\n]*\]\([^)\n]*\)/g, // Markdown links and images
    /<[^>\n]+>/g, // HTML tags and autolinks
    /\bhttps?:\/\/[^\s)>\]]+/g, // bare URLs
    /%%[\s\S]*?%%/g, // comments
    /\$\$[\s\S]*?\$\$|\$[^$\n]+\$/g, // math
    /(?:^|\s)#[\p{L}\p{N}_/-]+/gu, // tags
  ];
  for (const re of patterns) {
    for (const m of text.matchAll(re)) {
      const lead = m[0].match(/^\s/) ? 1 : 0;
      out.push({ start: m.index! + lead, end: m.index! + m[0].length });
    }
  }
  out.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Range[] = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  return merged;
}

/** True when [start, end) touches any of the sorted, merged ranges. */
export function overlapsMasked(ranges: Range[], start: number, end: number): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid];
    if (r.end <= start) lo = mid + 1;
    else if (r.start >= end) hi = mid - 1;
    else return true;
  }
  return false;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

function lineOf(starts: number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Finds whole-word occurrences of any of `names` in plain text, outside links, code and
 * frontmatter. Longer names win over their prefixes ("Project Atlas" over "Project").
 */
export function findMentions(
  text: string,
  names: string[],
  opts: { matchCase?: boolean; ignoreAccents?: boolean; extraMasks?: Range[] } = {},
): Mention[] {
  const clean = [...new Set(names.map((n) => n.trim()).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!clean.length) return [];
  // Accent-insensitive matching runs on folded text; the fold keeps a patch to map hits back to the original.
  const folded = opts.ignoreAccents ? foldBase(text) : null;
  const hay = folded && folded.patch ? folded.text : text;
  const patch = folded?.patch ?? null;
  const prep = (n: string) => (opts.ignoreAccents ? foldBase(n).text : n);
  const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${clean.map((n) => escapeRegex(prep(n))).join('|')})(?![\\p{L}\\p{N}_])`, opts.matchCase ? 'gu' : 'giu');
  const masks = maskedRanges(text, opts.extraMasks);
  const starts = lineStarts(text);
  const out: Mention[] = [];
  const byKey = new Map(clean.map((n) => [opts.matchCase ? prep(n) : prep(n).toLowerCase(), n]));
  for (const m of hay.matchAll(re)) {
    const start = patch ? toOriginal(patch, m.index!) : m.index!;
    const end = patch ? toOriginal(patch, m.index! + m[0].length, true) : m.index! + m[0].length;
    if (overlapsMasked(masks, start, end)) continue;
    const name = byKey.get(opts.matchCase ? m[0] : m[0].toLowerCase()) ?? m[0];
    out.push({ start, end, line: lineOf(starts, start), matched: text.slice(start, end), name });
  }
  return out;
}

export interface NameIndex {
  /** Lowercased normalized name -> paths that carry it (file name or alias). */
  map: Map<string, string[]>;
  maxWords: number;
}

const WORD_RE = /[\p{L}\p{N}_]+(?:[-'’][\p{L}\p{N}_]+)*/gu;

function nameKey(name: string): { key: string; words: number } | null {
  const words = name.match(WORD_RE);
  if (!words) return null;
  return { key: words.join(' ').toLowerCase(), words: words.length };
}

/** Index of note names and aliases for scanning one note's text without touching the vault. */
export function buildNameIndex(entries: { name: string; path: string }[], minLength = 3, maxWordsCap = 8): NameIndex {
  const map = new Map<string, string[]>();
  let maxWords = 1;
  for (const e of entries) {
    const k = nameKey(e.name);
    if (!k || k.key.length < minLength || k.words > maxWordsCap) continue;
    maxWords = Math.max(maxWords, k.words);
    const list = map.get(k.key);
    if (!list) map.set(k.key, [e.path]);
    else if (!list.includes(e.path)) list.push(e.path);
  }
  return { map, maxWords };
}

export interface NameMention extends Mention {
  /** Candidate target paths, shortest path first. */
  paths: string[];
}

/** Finds mentions of any indexed note name in `text`. Cost depends on the text, not on the index size. */
export function findNameMentions(text: string, index: NameIndex, opts: { exclude?: Set<string>; extraMasks?: Range[] } = {}): NameMention[] {
  if (!index.map.size) return [];
  const masks = maskedRanges(text, opts.extraMasks);
  const starts = lineStarts(text);
  const tokens: Range[] = [];
  for (const m of text.matchAll(WORD_RE)) tokens.push({ start: m.index!, end: m.index! + m[0].length });
  const out: NameMention[] = [];
  let i = 0;
  while (i < tokens.length) {
    let hit = false;
    const maxN = Math.min(index.maxWords, tokens.length - i);
    for (let n = maxN; n >= 1; n--) {
      let ok = true;
      for (let j = i; j < i + n - 1; j++) {
        if (!/^[ \t]+$/.test(text.slice(tokens[j].end, tokens[j + 1].start))) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const start = tokens[i].start;
      const end = tokens[i + n - 1].end;
      const k = nameKey(text.slice(start, end));
      const paths = k && index.map.get(k.key);
      if (!paths) continue;
      const usable = opts.exclude ? paths.filter((p) => !opts.exclude!.has(p)) : paths;
      if (!usable.length || overlapsMasked(masks, start, end)) continue;
      out.push({ start, end, line: lineOf(starts, start), matched: text.slice(start, end), name: k!.key, paths: [...usable].sort((a, b) => a.length - b.length) });
      i += n;
      hit = true;
      break;
    }
    if (!hit) i++;
  }
  return out;
}

export interface Replacement {
  start: number;
  end: number;
  text: string;
}

/** Applies non-overlapping replacements, last position first so offsets stay valid. */
export function applyReplacements(text: string, reps: Replacement[]): string {
  let out = text;
  for (const r of [...reps].sort((a, b) => b.start - a.start)) out = out.slice(0, r.start) + r.text + out.slice(r.end);
  return out;
}

/**
 * Finds `matched` near `hint` when the file changed since the mention was found. Returns the new
 * range or null when the text is gone.
 */
export function relocate(text: string, matched: string, hint: number): Range | null {
  const lower = text.toLowerCase();
  const needle = matched.toLowerCase();
  let best: number | null = null;
  for (let i = lower.indexOf(needle); i >= 0; i = lower.indexOf(needle, i + 1)) {
    const before = text[i - 1];
    const after = text[i + needle.length];
    if ((before && /[\p{L}\p{N}_]/u.test(before)) || (after && /[\p{L}\p{N}_]/u.test(after))) continue;
    if (i === hint) return { start: i, end: i + needle.length };
    if (best === null || Math.abs(i - hint) < Math.abs(best - hint)) best = i;
  }
  return best === null ? null : { start: best, end: best + needle.length };
}

/** The line containing `offset`, trimmed to about `radius` characters around it. */
export function lineContext(text: string, start: number, end: number, radius = 60): { before: string; hit: string; after: string } {
  let ls = text.lastIndexOf('\n', start - 1) + 1;
  let le = text.indexOf('\n', end);
  if (le < 0) le = text.length;
  let lead = '';
  let tail = '';
  if (start - ls > radius) {
    ls = start - radius;
    lead = '…';
  }
  if (le - end > radius) {
    le = end + radius;
    tail = '…';
  }
  return { before: lead + text.slice(ls, start), hit: text.slice(start, end), after: text.slice(end, le) + tail };
}
