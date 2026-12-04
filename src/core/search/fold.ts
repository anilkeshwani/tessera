/**
 * Accent and case folding shared by full-text search, the quick switcher and suggestions.
 *
 * `foldBase` strips accents and decomposes compatibility forms but keeps case; `lowerFold` then
 * lowercases without changing the length, so folding for comparison is `lowerFold(foldBase(s).text)`.
 * The patch records every change so offsets in the folded text map back to the original and the
 * original can be rebuilt without storing it.
 */

/** Letters that NFKD keeps whole but that people type without the stroke or as two letters. */
const EXTRA: Record<string, string> = {
  ß: 'ss', ẞ: 'SS', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', ł: 'l', Ł: 'L', đ: 'd', Đ: 'D', ð: 'd', Ð: 'D',
  þ: 'th', Þ: 'TH', ħ: 'h', Ħ: 'H', ı: 'i', ŧ: 't', Ŧ: 'T', ŀ: 'l', Ŀ: 'L', ſ: 's', ς: 'σ', ƀ: 'b', ɨ: 'i', ʉ: 'u',
};

// Only the Latin combining diacritics are stripped: other marks carry meaning (kana voicing, Indic vowels).
const MARKS = /[̀-ͯ᪰-᫿᷀-᷿⃐-⃿︠-︯]/g;
const NON_ASCII = /[^\x00-\x7f]/;
const NON_ASCII_RUN = /[^\x00-\x7f]+/g;

/** Latin, Greek, Cyrillic, punctuation, letterlike and enclosed forms, Latin ligatures and full-width ASCII. CJK, Hangul and emoji stay as they are. */
function decomposes(cp: number): boolean {
  return (cp >= 0xa0 && cp < 0x590) || (cp >= 0x1d00 && cp < 0x2500) || (cp >= 0xfb00 && cp < 0xfb07) || (cp >= 0xfe20 && cp < 0xfe30) || (cp >= 0xff01 && cp < 0xff5f);
}

const memo = new Map<string, string>();

/** The case-preserving fold of one code point. */
function foldChar(ch: string, cp: number): string {
  let r = memo.get(ch);
  if (r !== undefined) return r;
  r = EXTRA[ch];
  if (r === undefined) {
    r = decomposes(cp) ? ch.normalize('NFKD').replace(MARKS, '') : ch;
    // A decomposition can leave a letter from the table (ǿ is ø with an acute).
    if (r.length && r !== ch) r = [...r].map((c) => EXTRA[c] ?? c).join('');
  }
  memo.set(ch, r);
  return r;
}

/**
 * Changes made by `foldBase`, in folded-text order.
 * `spans` holds [foldedStart, foldedEnd, originalStart, originalEnd] for every change that alters the length
 * (ß to ss, a dropped combining mark, an ellipsis to three dots); `spanText` is their original text, concatenated.
 * `subs` holds the offsets of one-for-one replacements (é to e) and `subText` their original characters.
 */
export interface FoldPatch {
  spans: Int32Array;
  spanText: string;
  subs: Int32Array;
  subText: string;
}

export interface Folded {
  /** Accents stripped, case kept. The same string as the input when nothing changed. */
  text: string;
  patch: FoldPatch | null;
}

/** Strips accents and decomposes compatibility forms, keeping case. ASCII input is returned as is. */
export function foldBase(s: string): Folded {
  if (!NON_ASCII.test(s)) return { text: s, patch: null };
  const parts: string[] = [];
  const spans: number[] = [];
  const subs: number[] = [];
  let spanText = '';
  let subText = '';
  let copied = 0;
  let delta = 0;
  NON_ASCII_RUN.lastIndex = 0;
  for (let m = NON_ASCII_RUN.exec(s); m; m = NON_ASCII_RUN.exec(s)) {
    const end = m.index + m[0].length;
    for (let i = m.index; i < end; ) {
      const cp = s.codePointAt(i)!;
      const w = cp > 0xffff ? 2 : 1;
      const ch = w === 1 ? s[i] : s.slice(i, i + 2);
      const f = foldChar(ch, cp);
      if (f !== ch) {
        parts.push(s.slice(copied, i), f);
        copied = i + w;
        const at = i + delta;
        if (f.length === 1 && w === 1) {
          subs.push(at);
          subText += ch;
        } else {
          spans.push(at, at + f.length, i, i + w);
          spanText += ch;
          delta += f.length - w;
        }
      }
      i += w;
    }
  }
  if (!subs.length && !spans.length) return { text: s, patch: null };
  parts.push(s.slice(copied));
  return { text: parts.join(''), patch: { spans: Int32Array.from(spans), spanText, subs: Int32Array.from(subs), subText } };
}

/** Lowercases with the same length as the input, so offsets carry over. Final sigma folds to sigma. */
export function lowerFold(s: string): string {
  let l = s.toLowerCase();
  if (l.length !== s.length) {
    l = '';
    for (let i = 0; i < s.length; i++) {
      const c = s[i].toLowerCase();
      l += c.length === 1 ? c : s[i];
    }
  }
  return l.includes('ς') ? l.replace(/ς/g, 'σ') : l;
}

/** The comparison form: no accents, lowercase. "Straße" and "STRASSE" both fold to "strasse". */
export function fold(s: string): string {
  return lowerFold(foldBase(s).text);
}

/** Index of the last span whose folded start is at or before `pos`, or -1. */
function spanAt(spans: Int32Array, pos: number, col: 0 | 2): number {
  let lo = 0;
  let hi = spans.length / 4 - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid * 4 + col] <= pos) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/**
 * Maps an offset in the folded text to the original. An offset inside an expansion (the second "s" of "ß")
 * maps to the start of the original character, or to its end when `end` is set, so ranges cover whole characters.
 */
export function toOriginal(patch: FoldPatch | null, pos: number, end = false): number {
  if (!patch || !patch.spans.length) return pos;
  const sp = patch.spans;
  const k = spanAt(sp, pos, 0);
  if (k < 0) return pos;
  const [fs, fe, os, oe] = [sp[k * 4], sp[k * 4 + 1], sp[k * 4 + 2], sp[k * 4 + 3]];
  if (pos >= fe) return pos - fe + oe;
  if (pos === fs) return os;
  return end ? oe : os;
}

/** Maps an offset in the original text to the folded text, the inverse of `toOriginal`. */
export function toFolded(patch: FoldPatch | null, pos: number, end = false): number {
  if (!patch || !patch.spans.length) return pos;
  const sp = patch.spans;
  const k = spanAt(sp, pos, 2);
  if (k < 0) return pos;
  const [fs, fe, os, oe] = [sp[k * 4], sp[k * 4 + 1], sp[k * 4 + 2], sp[k * 4 + 3]];
  if (pos >= oe) return pos - oe + fe;
  if (pos === os) return fs;
  return end ? fe : fs;
}

function lowerBound(a: Int32Array, v: number, stride: number): number {
  let lo = 0;
  let hi = a.length / stride;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid * stride] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The original text behind folded[from, to). With no arguments, the whole original.
 * A dropped combining mark belongs to the character before it, so it is included at the end and left out at the start.
 */
export function unfold(folded: string, patch: FoldPatch | null, from = 0, to = folded.length): string {
  if (!patch) return folded.slice(from, to);
  const { spans, subs, subText } = patch;
  let si = lowerBound(subs, from, 1);
  let pi = lowerBound(spans, from, 4);
  // Skip dropped marks at `from` and expansions that started before it.
  while (pi * 4 < spans.length && spans[pi * 4] === from && spans[pi * 4 + 1] === from) pi++;
  let spanOff = 0;
  for (let k = 0; k < pi; k++) spanOff += spans[k * 4 + 3] - spans[k * 4 + 2];
  let out = '';
  let cur = from;
  for (;;) {
    const sAt = si < subs.length ? subs[si] : Infinity;
    const pAt = pi * 4 < spans.length ? spans[pi * 4] : Infinity;
    const pEmpty = pAt !== Infinity && spans[pi * 4 + 1] === pAt;
    if (sAt < to && sAt <= pAt && !(sAt === pAt && pEmpty)) {
      out += folded.slice(cur, sAt) + subText[si];
      cur = sAt + 1;
      si++;
    } else if (pAt < to || (pAt === to && pEmpty)) {
      const olen = spans[pi * 4 + 3] - spans[pi * 4 + 2];
      out += folded.slice(cur, pAt) + patch.spanText.slice(spanOff, spanOff + olen);
      spanOff += olen;
      cur = Math.max(cur, spans[pi * 4 + 1]);
      pi++;
    } else break;
  }
  return out + folded.slice(Math.min(cur, to), to);
}

/** True when folded[from, to) is the original text unchanged. */
export function unchanged(patch: FoldPatch | null, from: number, to: number): boolean {
  if (!patch) return true;
  const si = lowerBound(patch.subs, from, 1);
  if (si < patch.subs.length && patch.subs[si] < to) return false;
  const sp = patch.spans;
  for (let k = spanAt(sp, to, 0); k >= 0 && sp[k * 4 + 1] >= from; k--) {
    const fs = sp[k * 4];
    const fe = sp[k * 4 + 1];
    if (fe > fs ? fs < to && fe > from : fs > from && fs <= to) return false;
  }
  return true;
}

/** A fold for `fuzzyMatch`: folded text plus the offset map back to the original. */
export function fuzzyFold(s: string): { text: string; map?: (pos: number, end: boolean) => number } {
  const f = foldBase(s);
  const p = f.patch;
  return p && p.spans.length ? { text: f.text, map: (pos, end) => toOriginal(p, pos, end) } : { text: f.text };
}
