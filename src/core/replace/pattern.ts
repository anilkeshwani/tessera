import { foldBase, lowerFold, toOriginal, unfold } from '../search/fold';
import { parseQuery, type QueryNode } from '../search/query';
import { findRegions, overlaps } from './regions';

/**
 * What vault-wide replace looks for: the one word, "phrase" or /regex/ of a search query, matched
 * the way the search index matches it (words ignore case and accents unless told otherwise, phrases
 * keep accents, regexes run on the original text with the "m" flag and never fold), so the preview
 * lists the hits the search highlights. Operators such as path:, file:, tag:, [property] and negated
 * terms only choose notes; the search engine applies them.
 */
export type Needle =
  | { kind: 'term'; value: string; phrase: boolean; cs: boolean; exact: boolean; wholeWord?: boolean }
  | { kind: 'regex'; source: string; cs: boolean; wholeWord?: boolean };

export type ReplaceQuery = { ok: true; needle: Needle } | { ok: false; reason: string };

export interface QueryFlags {
  matchCase: boolean;
  matchAccents: boolean;
  wholeWord?: boolean;
}

export const NO_NEEDLE = 'Add a word, a "phrase" or a /regular expression/ to replace. Operators such as path: and tag: only choose the notes.';
export const MANY_NEEDLES = 'Replace works on one word, "phrase" or /regular expression/ at a time. To replace several words as one, put them in quotes.';
export const NO_OR = 'Replace cannot use OR. Search for one word, "phrase" or /regular expression/.';
export const NO_SCOPE = 'Replace cannot use line:, block:, section: or task: yet. Use path:, file:, tag: or [property] to choose notes.';

function hasNeedle(n: QueryNode): boolean {
  switch (n.type) {
    case 'term':
    case 'regex':
      return true;
    case 'and':
    case 'or':
      return n.children.some(hasNeedle);
    case 'op':
      return !['file', 'path', 'tag'].includes(n.op) && hasNeedle(n.child);
    default:
      return false;
  }
}

/** Reads the replace target out of a search query, or says why the query cannot drive a replace. */
export function replaceQuery(query: string, flags: QueryFlags): ReplaceQuery {
  let ast: QueryNode | null;
  try {
    ast = parseQuery(query);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
  if (!ast) return { ok: false, reason: NO_NEEDLE };
  const found: Needle[] = [];
  let problem: string | null = null;
  const walk = (n: QueryNode, cs: boolean, exact: boolean): void => {
    switch (n.type) {
      case 'term':
        if (n.value) found.push({ kind: 'term', value: n.value, phrase: n.phrase, cs, exact });
        return;
      case 'regex':
        found.push({ kind: 'regex', source: n.source, cs });
        return;
      case 'and':
        for (const c of n.children) walk(c, cs, exact);
        return;
      case 'or':
        if (hasNeedle(n)) problem ??= NO_OR;
        return;
      case 'not':
      case 'prop':
        return;
      case 'op':
        switch (n.op) {
          case 'file':
          case 'path':
          case 'tag':
            return;
          case 'content':
            return walk(n.child, cs, exact);
          case 'match-case':
            return walk(n.child, true, exact);
          case 'ignore-case':
            return walk(n.child, false, exact);
          case 'match-accents':
            return walk(n.child, cs, true);
          case 'ignore-accents':
            return walk(n.child, cs, false);
          default:
            if (hasNeedle(n.child)) problem ??= NO_SCOPE;
            return;
        }
    }
  };
  walk(ast, flags.matchCase, flags.matchAccents);
  if (problem) return { ok: false, reason: problem };
  if (found.length > 1) return { ok: false, reason: MANY_NEEDLES };
  if (!found.length) return { ok: false, reason: NO_NEEDLE };
  const needle = found[0];
  if (flags.wholeWord) needle.wholeWord = true;
  if (needle.kind === 'regex') {
    try {
      new RegExp(needle.source, 'gm');
    } catch (err) {
      return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
  }
  return { ok: true, needle };
}

/** One hit in original-text offsets. Regex hits keep their groups for "$1" and "$<name>". */
export interface Occurrence {
  start: number;
  end: number;
  groups?: (string | undefined)[];
  named?: Record<string, string | undefined>;
  /** Inside a link target; set only when link targets are included. */
  link?: boolean;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

/** Lowercase with the same length, as the search index lowers text. */
function lowerSameLength(s: string): string {
  const l = s.toLowerCase();
  if (l.length === s.length) return l;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i].toLowerCase();
    out += c.length === 1 ? c : s[i];
  }
  return out;
}

/** Every hit of `needle` in `text`, in order and never overlapping. Zero-length regex hits are skipped. */
export function findOccurrences(text: string, needle: Needle): Occurrence[] {
  const out: Occurrence[] = [];
  const boundary = (start: number, end: number) => !needle.wholeWord || (!/[\p{L}\p{N}\p{M}_]$/u.test(text.slice(Math.max(0, start - 2), start)) && !/^[\p{L}\p{N}\p{M}_]/u.test(text.slice(end, end + 2)));
  if (needle.kind === 'regex') {
    const re = new RegExp(needle.source, needle.cs ? 'gm' : 'gim');
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (!m[0].length) {
        re.lastIndex = m.index + 1;
        continue;
      }
      const o: Occurrence = { start: m.index, end: m.index + m[0].length };
      if (!boundary(o.start, o.end)) continue;
      if (m.length > 1) o.groups = m.slice(1);
      if (m.groups) o.named = { ...m.groups };
      out.push(o);
    }
    return out;
  }
  const base = foldBase(needle.value).text;
  const exactForm = needle.value.normalize('NFC');
  const exactLower = lowerSameLength(exactForm);
  const word = needle.cs ? base : lowerFold(base);
  if (!word) return out;
  const exact = needle.exact || needle.phrase;
  const f = foldBase(text);
  const hay = f.text;
  const verify = exact && (f.patch !== null || base !== needle.value);
  const re = needle.cs ? null : new RegExp(escapeRegex(word), 'gim');
  const next = (from: number): number => {
    if (!re) return hay.indexOf(word, from);
    re.lastIndex = from;
    return re.exec(hay)?.index ?? -1;
  };
  let advance = 1;
  for (let i = next(0); i >= 0; i = next(i + advance)) {
    advance = 1;
    if (verify) {
      const o = unfold(hay, f.patch, i, i + word.length).normalize('NFC');
      if (needle.cs ? o !== exactForm : lowerSameLength(o) !== exactLower) continue;
    }
    const start = toOriginal(f.patch, i);
    const end = toOriginal(f.patch, i + word.length, true);
    // A hit that starts or ends inside an expanded character (one "f" of "ﬃ", one "s" of "ß") has
    // no source range of its own: replacing the whole character would also replace what it did not match.
    if (start !== toOriginal(f.patch, i, true) || end !== toOriginal(f.patch, i + word.length)) continue;
    if (out.length && start < out[out.length - 1].end) continue;
    if (!boundary(start, end)) continue;
    out.push({ start, end });
    advance = word.length;
  }
  return out;
}

export interface Guards {
  /** Leave code blocks and inline code alone. */
  skipCode: boolean;
  /** Leave link targets alone. */
  skipLinks: boolean;
}

export interface Scan {
  /** Hits the replace may change, in order. */
  occ: Occurrence[];
  /** Hits left out, by reason. Property names are always left out. */
  left: { key: number; code: number; link: number };
}

/** The replaceable hits of `needle` in `text` under `guards`. */
export function scanText(text: string, needle: Needle, guards: Guards): Scan {
  const all = findOccurrences(text, needle);
  const left = { key: 0, code: 0, link: 0 };
  if (!all.length) return { occ: all, left };
  const r = findRegions(text);
  const occ: Occurrence[] = [];
  for (const o of all) {
    if (overlaps(r.key, o.start, o.end)) left.key++;
    else if (overlaps(r.code, o.start, o.end)) {
      if (guards.skipCode) left.code++;
      else occ.push(o);
    } else if (overlaps(r.link, o.start, o.end)) {
      if (guards.skipLinks) left.link++;
      else occ.push({ ...o, link: true });
    } else occ.push(o);
  }
  return { occ, left };
}
