/**
 * Moment-style date formats for periodic note names, both ways: a day number to a name and a name
 * back to a day. Week tokens follow a `WeekSystem`: `W`, `WW` and `GGGG` count ISO weeks, while
 * `w`, `ww` and `gggg` count weeks from the "Week starts on" setting. Month and weekday names are
 * English in file names, as they always were, so renaming the app's locale never orphans notes.
 */
import {
  addPeriods, dayOf, daysInMonth, ISO_WEEKS, periodStart, quarterOf, weekday, weekNumber, weekStartFromNumber, ymd,
  type PeriodKind, type WeekSystem,
} from './periodDates';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// The date tokens of dayjs with its advanced-format plugin, which daily notes have always used, so
// an existing format names the same files. Any other letter is literal text, as in dayjs.
type TokenKind =
  | 'YYYY' | 'YY' | 'GGGG' | 'gggg' | 'Q' | 'MMMM' | 'MMM' | 'MM' | 'M' | 'Do' | 'DD' | 'D'
  | 'dddd' | 'ddd' | 'dd' | 'd' | 'WW' | 'W' | 'ww' | 'wo' | 'w';

const TOKENS: TokenKind[] = ['YYYY', 'YY', 'GGGG', 'gggg', 'MMMM', 'MMM', 'MM', 'M', 'Do', 'DD', 'D', 'dddd', 'ddd', 'dd', 'd', 'WW', 'W', 'ww', 'wo', 'w', 'Q'];

/** Tokens dayjs formats that do not name a calendar day: times, offsets, timestamps and localized presets. */
const UNSUPPORTED = ['LLLL', 'LLL', 'LTS', 'LL', 'LT', 'L', 'llll', 'lll', 'll', 'l', 'SSS', 'HH', 'H', 'hh', 'h', 'kk', 'k', 'mm', 'm', 'ss', 's', 'A', 'a', 'ZZ', 'Z', 'X', 'x', 'zzz', 'z'];

export type Part = { lit: string } | { tok: TokenKind };

export interface CompiledFormat {
  source: string;
  parts: Part[];
  /** dayjs tokens this engine does not read, such as `HH`. */
  unsupported: string[];
  /** An unclosed "[" escape. */
  unbalanced: boolean;
  regex: RegExp;
  groups: TokenKind[];
}

const cache = new Map<string, CompiledFormat>();

export function compileFormat(format: string): CompiledFormat {
  const hit = cache.get(format);
  if (hit) return hit;
  const parts: Part[] = [];
  const unsupported: string[] = [];
  let unbalanced = false;
  const lit = (s: string) => {
    const last = parts[parts.length - 1];
    if (last && 'lit' in last) last.lit += s;
    else parts.push({ lit: s });
  };
  let i = 0;
  outer: while (i < format.length) {
    if (format[i] === '[') {
      const end = format.indexOf(']', i + 1);
      if (end < 0) {
        unbalanced = true;
        lit(format.slice(i + 1));
        break;
      }
      lit(format.slice(i + 1, end));
      i = end + 1;
      continue;
    }
    for (const t of TOKENS) {
      if (format.startsWith(t, i)) {
        parts.push({ tok: t });
        i += t.length;
        continue outer;
      }
    }
    for (const u of UNSUPPORTED) {
      if (format.startsWith(u, i)) {
        if (!unsupported.includes(u)) unsupported.push(u);
        lit(u);
        i += u.length;
        continue outer;
      }
    }
    lit(format[i]);
    i++;
  }
  const groups: TokenKind[] = [];
  let pattern = '^';
  for (const p of parts) {
    if ('lit' in p) pattern += p.lit.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    else {
      groups.push(p.tok);
      pattern += `(${PATTERNS[p.tok]})`;
    }
  }
  const compiled: CompiledFormat = { source: format, parts, unsupported, unbalanced, regex: new RegExp(pattern + '$'), groups };
  if (cache.size > 200) cache.clear();
  cache.set(format, compiled);
  return compiled;
}

const names = (list: string[], n?: number) => list.map((s) => (n ? s.slice(0, n) : s)).join('|');
const ORD = '(?:st|nd|rd|th)';

const PATTERNS: Record<TokenKind, string> = {
  YYYY: '\\d{4}', YY: '\\d{2}', GGGG: '\\d{4}', gggg: '\\d{4}', Q: '[1-4]',
  MMMM: names(MONTHS), MMM: names(MONTHS, 3), MM: '\\d{2}', M: '\\d{1,2}',
  Do: `\\d{1,2}${ORD}`, DD: '\\d{2}', D: '\\d{1,2}',
  dddd: names(WEEKDAYS), ddd: names(WEEKDAYS, 3), dd: names(WEEKDAYS, 2), d: '[0-6]',
  WW: '\\d{2}', W: '\\d{1,2}', ww: '\\d{2}', wo: `\\d{1,2}${ORD}`, w: '\\d{1,2}',
};

export function ordinal(n: number): string {
  const s = n % 100;
  if (s >= 11 && s <= 13) return `${n}th`;
  return n + (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');

function formatToken(t: TokenKind, day: number, ws: WeekSystem): string {
  const { y, m, d } = ymd(day);
  switch (t) {
    case 'YYYY': return pad(y, 4);
    case 'YY': return pad(((y % 100) + 100) % 100, 2);
    case 'GGGG': return pad(weekNumber(day, ISO_WEEKS).weekYear, 4);
    case 'gggg': return pad(weekNumber(day, ws).weekYear, 4);
    case 'Q': return String(quarterOf(m));
    case 'MMMM': return MONTHS[m];
    case 'MMM': return MONTHS[m].slice(0, 3);
    case 'MM': return pad(m + 1, 2);
    case 'M': return String(m + 1);
    case 'Do': return ordinal(d);
    case 'DD': return pad(d, 2);
    case 'D': return String(d);
    case 'dddd': return WEEKDAYS[weekday(day)];
    case 'ddd': return WEEKDAYS[weekday(day)].slice(0, 3);
    case 'dd': return WEEKDAYS[weekday(day)].slice(0, 2);
    case 'd': return String(weekday(day));
    case 'WW': return pad(weekNumber(day, ISO_WEEKS).week, 2);
    case 'W': return String(weekNumber(day, ISO_WEEKS).week);
    case 'ww': return pad(weekNumber(day, ws).week, 2);
    case 'wo': return ordinal(weekNumber(day, ws).week);
    case 'w': return String(weekNumber(day, ws).week);
  }
}

export function formatDay(day: number, format: string | CompiledFormat, ws: WeekSystem): string {
  const c = typeof format === 'string' ? compileFormat(format) : format;
  let out = '';
  for (const p of c.parts) out += 'lit' in p ? p.lit : formatToken(p.tok, day, ws);
  return out;
}

const twoDigitYear = (n: number) => n + (n > 68 ? 1900 : 2000);

/**
 * Strictly reads `text` written with `format`: the result formats back to exactly `text`, as in
 * dayjs strict mode. Fields the format lacks take their first value (week 1 day 1, January 1).
 */
export function parseDay(text: string, format: string | CompiledFormat, ws: WeekSystem): number | null {
  const c = typeof format === 'string' ? compileFormat(format) : format;
  if (c.unbalanced || c.unsupported.length) return null;
  const match = c.regex.exec(text);
  if (!match) return null;
  let Y: number | undefined, M: number | undefined, D: number | undefined, Q: number | undefined;
  let isoYear: number | undefined, isoWeek: number | undefined, sysYear: number | undefined, sysWeek: number | undefined;
  let wd: number | undefined;
  c.groups.forEach((t, i) => {
    const s = match[i + 1];
    const n = parseInt(s, 10);
    switch (t) {
      case 'YYYY': Y = n; break;
      case 'YY': Y = twoDigitYear(n); break;
      case 'GGGG': isoYear = n; break;
      case 'gggg': sysYear = n; break;
      case 'Q': Q = n; break;
      case 'MMMM': M = MONTHS.indexOf(s); break;
      case 'MMM': M = MONTHS.findIndex((x) => x.startsWith(s)); break;
      case 'MM': case 'M': M = n - 1; break;
      case 'Do': case 'DD': case 'D': D = n; break;
      case 'dddd': wd = WEEKDAYS.indexOf(s); break;
      case 'ddd': case 'dd': wd = WEEKDAYS.findIndex((x) => x.startsWith(s)); break;
      case 'd': wd = n; break;
      case 'WW': case 'W': isoWeek = n; break;
      case 'ww': case 'wo': case 'w': sysWeek = n; break;
    }
  });
  let day: number | null = null;
  if (Y !== undefined && M !== undefined && D !== undefined) {
    if (M < 0 || M > 11 || D < 1 || D > daysInMonth(Y, M)) return null;
    day = dayOf(Y, M, D);
  } else if (isoWeek !== undefined && (isoYear ?? Y) !== undefined) {
    const start = weekStartFromNumber((isoYear ?? Y)!, isoWeek, ISO_WEEKS);
    if (start === null) return null;
    day = start + (wd === undefined ? 0 : (wd - 1 + 7) % 7);
  } else if (sysWeek !== undefined && (sysYear ?? Y) !== undefined) {
    const start = weekStartFromNumber((sysYear ?? Y)!, sysWeek, ws);
    if (start === null) return null;
    day = start + (wd === undefined ? 0 : (wd - ws.firstDay + 7) % 7);
  } else if (Y !== undefined && M !== undefined) {
    if (M < 0 || M > 11) return null;
    day = dayOf(Y, M, 1);
  } else if (Y !== undefined && Q !== undefined) {
    day = dayOf(Y, (Q - 1) * 3, 1);
  } else if (Y !== undefined) {
    day = dayOf(Y, 0, 1);
  }
  if (day === null) return null;
  return formatDay(day, c, ws) === text ? day : null;
}

/** Reads a note name as the start of a period, or null when it does not name one exactly. */
export function parsePeriodName(kind: PeriodKind, text: string, format: string | CompiledFormat, ws: WeekSystem): number | null {
  const day = parseDay(text, format, ws);
  if (day === null) return null;
  const start = periodStart(kind, day, ws);
  return start === day || formatDay(start, format, ws) === text ? start : null;
}

// ---- validation ----

export interface FormatCheck {
  /** "error" means notes with this format could not be found again; "warning" means they could, with a catch. */
  level: 'ok' | 'warning' | 'error';
  message?: string;
}

const ILLEGAL = /[\\:*?"<>|\u0000-\u001f]/;

/** Period starts around every new year from 2018 to 2034 plus every day of 2028, a leap year. */
function samplePeriods(kind: PeriodKind, ws: WeekSystem): number[] {
  const out = new Set<number>();
  const add = (day: number) => out.add(periodStart(kind, day, ws));
  for (let y = 2018; y <= 2034; y++) {
    const jan1 = dayOf(y, 0, 1);
    for (let d = -12; d <= 12; d++) add(jan1 + d);
  }
  const from = dayOf(2028, 0, 1);
  for (let d = 0; d < 366; d++) add(from + d);
  // Neighbors of every sampled period, so names that skip a period also collide or fail.
  for (const s of [...out]) {
    out.add(addPeriods(kind, s, 1, ws));
    out.add(addPeriods(kind, s, -1, ws));
  }
  return [...out].sort((a, b) => a - b);
}

const has = (c: CompiledFormat, ...t: TokenKind[]) => c.groups.some((g) => t.includes(g));
const hasWeekTokens = (c: CompiledFormat) => has(c, 'W', 'WW', 'w', 'ww', 'wo');

function roundTripHint(kind: PeriodKind, c: CompiledFormat, ws: WeekSystem): string {
  if (kind === 'week' && has(c, 'W', 'WW') && (ws.firstDay !== 1 || ws.minDays !== 4)) return 'W and GGGG count ISO weeks, which start on Monday, but your weeks start on another day. Use w and gggg.';
  if (kind === 'week' || has(c, 'W', 'WW', 'w', 'ww', 'wo')) {
    if (has(c, 'W', 'WW') && !has(c, 'GGGG') && has(c, 'YYYY', 'YY')) return 'Use GGGG for the year with WW: YYYY is the calendar year, which differs from the week\'s year around January 1.';
    if (has(c, 'w', 'ww', 'wo') && !has(c, 'gggg') && has(c, 'YYYY', 'YY')) return 'Use gggg for the year with ww: YYYY is the calendar year, which differs from the week\'s year around January 1.';
    if (has(c, 'W', 'WW') && has(c, 'gggg')) return 'Pair WW with GGGG (ISO weeks) or ww with gggg (weeks from your week start).';
    if (has(c, 'w', 'ww', 'wo') && has(c, 'GGGG')) return 'Pair ww with gggg (weeks from your week start) or WW with GGGG (ISO weeks).';
  }
  return `The format needs ${NEEDS[kind]}.`;
}

const NEEDS: Record<PeriodKind, string> = {
  day: 'a day, for example YYYY-MM-DD',
  week: 'a week, for example gggg-[W]ww',
  month: 'a month, for example YYYY-MM',
  quarter: 'a quarter, for example YYYY-[Q]Q',
  year: 'a year, for example YYYY',
};

/**
 * Checks that every period gets its own name and that the name reads back as that period, so the
 * calendar and the previous and next commands can find the notes.
 */
export function checkFormat(kind: PeriodKind, format: string, ws: WeekSystem): FormatCheck {
  if (!format.trim()) return { level: 'ok' };
  const c = compileFormat(format);
  if (c.unbalanced) return { level: 'error', message: 'A "[" has no closing "]".' };
  if (c.unsupported.length) return { level: 'error', message: `${c.unsupported.join(', ')} ${c.unsupported.length > 1 ? 'are' : 'is'} not a date token Tessera can read back from a file name. Put literal text in [brackets].` };
  if (!c.groups.length) return { level: 'error', message: `The format has no date tokens, so every note would get the same name. It needs ${NEEDS[kind]}.` };
  const seen = new Map<string, number>();
  for (const start of samplePeriods(kind, ws)) {
    const name = formatDay(start, c, ws);
    const segments = name.split('/');
    if (ILLEGAL.test(name)) return { level: 'error', message: `Names would contain a character file names cannot hold: ${name}` };
    if (segments.some((s) => !s.trim() || s === '.' || s === '..')) return { level: 'error', message: `Names would have an empty or dot folder name: ${name}` };
    const other = seen.get(name);
    if (other !== undefined) return { level: 'error', message: `Two different ${kind === 'day' ? 'days' : kind + 's'} would both be named ${name}. ${hasWeekTokens(c) ? roundTripHint(kind, c, ws) : `The format needs ${NEEDS[kind]}.`}` };
    seen.set(name, start);
    if (parsePeriodName(kind, name, c, ws) !== start) return { level: 'error', message: `${name} would not read back as the same ${kind}. ${roundTripHint(kind, c, ws)}` };
  }
  if (/[#^[\]|]/.test(formatDay(samplePeriods(kind, ws)[0], c, ws))) return { level: 'warning', message: 'Names would contain #, ^ or |, which links cannot point to.' };
  return { level: 'ok' };
}
