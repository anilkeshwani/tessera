/**
 * Calendar days as integers (days since 1970-01-01 in the proleptic Gregorian calendar). Task dates
 * have no time zone, so all date arithmetic happens on these numbers and never on `Date` objects,
 * which keeps daylight-saving changes out of recurrence and bucketing.
 */

const MS_DAY = 86_400_000;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function dayOf(y: number, m: number, d: number): number {
  return Date.UTC(y, m - 1, d) / MS_DAY;
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Day number of a real `YYYY-MM-DD` date, or null. */
export function parseDay(s: string): number | null {
  const m = DAY_RE.exec(s);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  return dayOf(y, mo, d);
}

export function ymd(n: number): { y: number; m: number; d: number } {
  const dt = new Date(n * MS_DAY);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

const pad = (n: number) => String(n).padStart(2, '0');

export function formatDay(n: number): string {
  const { y, m, d } = ymd(n);
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** 0 for Sunday through 6 for Saturday. */
export function weekday(n: number): number {
  return (((n + 4) % 7) + 7) % 7;
}

/** The Monday on or before `n`. */
export function weekStart(n: number, firstDay = 1): number {
  return n - ((weekday(n) - firstDay + 7) % 7);
}

/** `months` months after `n`, with the day clamped to the target month's length. */
export function addMonths(n: number, months: number, day?: number): number {
  const { y, m, d } = ymd(n);
  const idx = y * 12 + (m - 1) + months;
  const ty = Math.floor(idx / 12), tm = (idx % 12) + 1;
  return dayOf(ty, tm, Math.min(day ?? d, daysInMonth(ty, tm)));
}

/** Today's day number in the local time zone (or `timeZone`). */
export function todayDay(now: Date = new Date(), timeZone?: string): number {
  if (!timeZone) return dayOf(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => +parts.find((p) => p.type === t)!.value;
  return dayOf(get('year'), get('month'), get('day'));
}

/** Local wall-clock time `minutes` after midnight on day `n`, as epoch milliseconds. */
export function localTime(n: number, minutes: number): number {
  const { y, m, d } = ymd(n);
  return new Date(y, m - 1, d, Math.floor(minutes / 60), minutes % 60).getTime();
}

/** "HH:MM" or "H:MM" to minutes after midnight, or null. */
export function parseClock(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const h = +m[1], mi = +m[2];
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}

export function formatClock(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const MONTH_NAMES = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Weekday index for a full name or a prefix of at least two letters ("mo", "tues"), else -1. */
export function weekdayIndex(word: string): number {
  const w = word.toLowerCase().replace(/\.$/, '');
  if (w.length < 2) return -1;
  return WEEKDAY_NAMES.findIndex((n) => n.startsWith(w) && (w.length >= 3 || w === 'mo' || w === 'tu' || w === 'we' || w === 'th' || w === 'fr' || w === 'sa' || w === 'su'));
}

/** Month (1-12) for a name or three-letter prefix ("sep", "sept"), else 0. */
export function monthIndex(word: string): number {
  const w = word.toLowerCase().replace(/\.$/, '');
  if (w.length < 3) return 0;
  return MONTH_NAMES.findIndex((n) => n.startsWith(w)) + 1;
}
