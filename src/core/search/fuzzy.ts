import type { FuzzyMatch } from './types';

const SCORE_MATCH = 16;
const BONUS_START = 10;
const BONUS_SEGMENT = 12;
const BONUS_WORD = 8;
const BONUS_CAMEL = 7;
const BONUS_CONSECUTIVE = 6;
const PENALTY_GAP = 3;
/** Per text character, so the shorter of two otherwise equal names ranks first. */
const PENALTY_LENGTH = 0.05;
const NEG = -0x3fffffff;

export interface PreparedFuzzy {
  original: string;
  lower: string;
  /** Per-character bonus for matching at that index. */
  bonus: Uint8Array;
}

// Offsets that change length under toLowerCase (for example 'İ') would break index mapping.
function lowerSafe(s: string): string {
  const l = s.toLowerCase();
  if (l.length === s.length) return l;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i].toLowerCase();
    out += c.length === 1 ? c : s[i];
  }
  return out;
}

function isSeparator(c: number): boolean {
  // space, _ - . : ; , ( ) [ ] { } and similar punctuation
  return c === 32 || c === 95 || c === 45 || c === 46 || c === 58 || c === 59 || c === 44 || c === 40 || c === 41 || c === 91 || c === 93 || c === 123 || c === 125 || c === 9;
}

export function prepareFuzzy(text: string): PreparedFuzzy {
  const lower = lowerSafe(text);
  const n = text.length;
  const bonus = new Uint8Array(n);
  let prevKind = 0; // 0 boundary, 1 lower, 2 upper, 3 digit, 4 other
  let prevSlash = true;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    let kind: number;
    if (c >= 48 && c <= 57) kind = 3;
    else if (text[i] !== lower[i]) kind = 2;
    else if (c < 128 ? c >= 97 && c <= 122 : text[i].toUpperCase() !== text[i]) kind = 1;
    else kind = isSeparator(c) || c === 47 || c === 92 ? 0 : 4;
    let b = 0;
    if (i === 0) b = BONUS_START;
    else if (prevSlash) b = BONUS_SEGMENT;
    else if (prevKind === 0) b = BONUS_WORD;
    else if ((prevKind === 1 && kind === 2) || ((prevKind === 1 || prevKind === 2) && kind === 3) || (prevKind === 3 && (kind === 1 || kind === 2))) b = BONUS_CAMEL;
    if (kind === 0 && (c === 47 || c === 92)) b = 0;
    bonus[i] = b;
    prevSlash = c === 47 || c === 92;
    prevKind = kind;
  }
  return { original: text, lower, bonus };
}

export interface PreparedQuery {
  lower: string;
}

/** Lowercases the query and drops whitespace. */
export function prepareFuzzyQuery(query: string): PreparedQuery {
  return { lower: lowerSafe(query).replace(/\s+/g, '') };
}

let scoreBuf = new Int32Array(1024);
let prevBuf = new Int32Array(1024);

export function fuzzyMatchPrepared(query: string | PreparedQuery, prepared: PreparedFuzzy): FuzzyMatch | null {
  const q = (typeof query === 'string' ? prepareFuzzyQuery(query) : query).lower;
  const m = q.length;
  if (m === 0) return { score: 0, ranges: [] };
  const { lower: t, bonus } = prepared;
  const n = t.length;
  if (m > n) return null;

  // Cheap subsequence reject before allocating DP rows.
  let pos = 0;
  for (let i = 0; i < m; i++) {
    pos = t.indexOf(q[i], pos);
    if (pos < 0) return null;
    pos++;
  }

  if (scoreBuf.length < m * n) {
    const size = Math.max(m * n, scoreBuf.length * 2);
    scoreBuf = new Int32Array(size);
    prevBuf = new Int32Array(size);
  }
  const S = scoreBuf;
  const P = prevBuf;

  const q0 = q.charCodeAt(0);
  for (let j = 0; j < n; j++) {
    if (t.charCodeAt(j) === q0) {
      S[j] = SCORE_MATCH + bonus[j];
    } else {
      S[j] = NEG;
    }
    P[j] = -1;
  }
  for (let i = 1; i < m; i++) {
    const qc = q.charCodeAt(i);
    const row = i * n;
    const up = row - n;
    let best = NEG;
    let bestK = -1;
    for (let j = 0; j < n; j++) {
      // Fold in k = j - 2 so `best` covers every k with a gap before j.
      if (j >= 2) {
        const v = S[up + j - 2];
        if (v > NEG && v - PENALTY_GAP > best) {
          best = v - PENALTY_GAP;
          bestK = j - 2;
        }
      }
      let s = NEG;
      let from = -1;
      if (j >= i && t.charCodeAt(j) === qc) {
        const gain = SCORE_MATCH + bonus[j];
        if (best > NEG) {
          s = best + gain;
          from = bestK;
        }
        const diag = S[up + j - 1];
        if (diag > NEG && diag + gain + BONUS_CONSECUTIVE > s) {
          s = diag + gain + BONUS_CONSECUTIVE;
          from = j - 1;
        }
      }
      S[row + j] = s;
      P[row + j] = from;
    }
  }

  const last = (m - 1) * n;
  let bestScore = NEG;
  let bestJ = -1;
  for (let j = 0; j < n; j++) {
    if (S[last + j] > bestScore) {
      bestScore = S[last + j];
      bestJ = j;
    }
  }
  if (bestJ < 0) return null;

  const ranges: [number, number][] = [];
  let j = bestJ;
  let runEnd = j + 1;
  for (let i = m - 1; i >= 0; i--) {
    const k = P[i * n + j];
    if (k !== j - 1 || i === 0) {
      ranges.push([j, runEnd]);
      runEnd = k + 1;
    }
    j = k;
  }
  ranges.reverse();
  return { score: bestScore - n * PENALTY_LENGTH, ranges };
}

/** Subsequence fuzzy match tuned for file names and command names. Null when `query` does not match. */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  return fuzzyMatchPrepared(prepareFuzzyQuery(query), prepareFuzzy(text));
}
