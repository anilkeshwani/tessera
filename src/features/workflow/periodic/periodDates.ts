/**
 * Calendar arithmetic for periodic notes on plain day numbers: days since 1970-01-01 in the
 * proleptic Gregorian calendar, computed through UTC so daylight saving never shifts a day.
 * Local dates enter and leave through `dayFromDate` and `dateFromDay`.
 */

export type PeriodKind = 'day' | 'week' | 'month' | 'quarter' | 'year';
export const PERIOD_KINDS: readonly PeriodKind[] = ['day', 'week', 'month', 'quarter', 'year'];

/**
 * How weeks are counted. `firstDay` is 0 for Sunday through 6 for Saturday. Week 1 of a week-year
 * is the first week with at least `minDays` days in that year, so ISO 8601 is Monday with 4.
 */
export interface WeekSystem {
  firstDay: number;
  minDays: number;
}

export const ISO_WEEKS: WeekSystem = { firstDay: 1, minDays: 4 };

export type WeekStartSetting = 'monday' | 'sunday' | 'saturday' | 'locale';

const MS_PER_DAY = 86_400_000;

export interface Ymd {
  y: number;
  /** 0 for January. */
  m: number;
  d: number;
}

export function dayOf(y: number, m: number, d: number): number {
  const t = new Date(0);
  t.setUTCFullYear(y, m, d);
  t.setUTCHours(0, 0, 0, 0);
  return Math.round(t.getTime() / MS_PER_DAY);
}

export function ymd(day: number): Ymd {
  const t = new Date(day * MS_PER_DAY);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth(), d: t.getUTCDate() };
}

/** 0 for Sunday through 6 for Saturday. 1970-01-01 was a Thursday. */
export function weekday(day: number): number {
  return (((day + 4) % 7) + 7) % 7;
}

/** The local calendar day of a moment. */
export function dayFromDate(date: Date): number {
  return dayOf(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Local midnight of a day, or the first moment of the day where midnight does not exist. */
export function dateFromDay(day: number): Date {
  const { y, m, d } = ymd(day);
  const out = new Date(y, m, d);
  if (y < 100) out.setFullYear(y);
  return out;
}

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  return dayOf(y, m + 1, 1) - dayOf(y, m, 1);
}

/** 1-based day of the year. */
export function dayOfYear(day: number): number {
  return day - dayOf(ymd(day).y, 0, 1) + 1;
}

/** "2026-12-04", the canonical key of a day. */
export function dayKey(day: number): string {
  const { y, m, d } = ymd(day);
  const yy = y < 0 ? '-' + String(-y).padStart(4, '0') : String(y).padStart(4, '0');
  return `${yy}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function parseDayKey(key: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const day = dayOf(+m[1], +m[2] - 1, +m[3]);
  return dayKey(day) === key ? day : null;
}

// ---- weeks ----

export function startOfWeek(day: number, ws: WeekSystem): number {
  return day - ((weekday(day) - ws.firstDay + 7) % 7);
}

/** The day that decides which week-year a week belongs to: its (8 - minDays)th day. */
function anchorOf(weekStart: number, ws: WeekSystem): number {
  return weekStart + 7 - ws.minDays;
}

export interface WeekNumber {
  weekYear: number;
  week: number;
}

export function weekNumber(day: number, ws: WeekSystem): WeekNumber {
  const anchor = anchorOf(startOfWeek(day, ws), ws);
  const weekYear = ymd(anchor).y;
  return { weekYear, week: Math.floor((anchor - dayOf(weekYear, 0, 1)) / 7) + 1 };
}

/** First day of week 1 of a week-year. */
export function firstWeekStart(weekYear: number, ws: WeekSystem): number {
  const jan1 = dayOf(weekYear, 0, 1);
  const start = startOfWeek(jan1, ws);
  return anchorOf(start, ws) < jan1 ? start + 7 : start;
}

export function weeksInWeekYear(weekYear: number, ws: WeekSystem): number {
  return (firstWeekStart(weekYear + 1, ws) - firstWeekStart(weekYear, ws)) / 7;
}

/** First day of a numbered week, or null when the week-year has no such week. */
export function weekStartFromNumber(weekYear: number, week: number, ws: WeekSystem): number | null {
  if (!Number.isInteger(week) || week < 1 || week > weeksInWeekYear(weekYear, ws)) return null;
  return firstWeekStart(weekYear, ws) + (week - 1) * 7;
}

const FIRST_DAY: Record<Exclude<WeekStartSetting, 'locale'>, WeekSystem> = {
  monday: ISO_WEEKS,
  // Regions that start weeks on Sunday or Saturday count week 1 as the week that holds January 1.
  sunday: { firstDay: 0, minDays: 1 },
  saturday: { firstDay: 6, minDays: 1 },
};

interface IntlWeekInfo {
  firstDay: number;
  minimalDays?: number;
}

/** First day and minimal days from CLDR through Intl, or null when the runtime has no week data. */
export function localeWeekSystem(locale?: string): WeekSystem | null {
  try {
    const loc = new Intl.Locale(locale || new Intl.DateTimeFormat().resolvedOptions().locale) as Intl.Locale & { getWeekInfo?: () => IntlWeekInfo; weekInfo?: IntlWeekInfo };
    const info = typeof loc.getWeekInfo === 'function' ? loc.getWeekInfo() : loc.weekInfo;
    if (!info || !(info.firstDay >= 1 && info.firstDay <= 7)) return null;
    const firstDay = info.firstDay % 7;
    // Intl dropped `minimalDays`; without it, Monday weeks count as ISO weeks and others start with January 1.
    const m = info.minimalDays;
    const minDays = m !== undefined && m >= 1 && m <= 7 ? m : firstDay === 1 ? 4 : 1;
    return { firstDay, minDays };
  } catch {
    return null;
  }
}

/** The week system for the "Week starts on" setting. "locale" falls back to ISO weeks. */
export function weekSystemFor(setting: WeekStartSetting | string | undefined, locale?: string): WeekSystem {
  if (setting === 'locale') return localeWeekSystem(locale) ?? ISO_WEEKS;
  return FIRST_DAY[setting as keyof typeof FIRST_DAY] ?? ISO_WEEKS;
}

// ---- periods ----

export function quarterOf(m: number): number {
  return Math.floor(m / 3) + 1;
}

/** First day of the period that contains `day`. */
export function periodStart(kind: PeriodKind, day: number, ws: WeekSystem): number {
  if (kind === 'day') return day;
  if (kind === 'week') return startOfWeek(day, ws);
  const { y, m } = ymd(day);
  if (kind === 'month') return dayOf(y, m, 1);
  if (kind === 'quarter') return dayOf(y, m - (m % 3), 1);
  return dayOf(y, 0, 1);
}

/** First day of the period `n` periods after the one starting at `start`. */
export function addPeriods(kind: PeriodKind, start: number, n: number, ws: WeekSystem): number {
  if (kind === 'day') return start + n;
  if (kind === 'week') return startOfWeek(start, ws) + 7 * n;
  const { y, m } = ymd(start);
  if (kind === 'month') return dayOf(y, m + n, 1);
  if (kind === 'quarter') return dayOf(y, m - (m % 3) + 3 * n, 1);
  return dayOf(y + n, 0, 1);
}

/** Last day of the period that starts at `start`. */
export function periodEnd(kind: PeriodKind, start: number, ws: WeekSystem): number {
  return addPeriods(kind, start, 1, ws) - 1;
}

/** Moves to the same day of the month `n` months away, clamped to the month's length. */
export function addMonthsClamped(day: number, n: number): number {
  const { y, m, d } = ymd(day);
  const target = dayOf(y, m + n, 1);
  const t = ymd(target);
  return dayOf(t.y, t.m, Math.min(d, daysInMonth(t.y, t.m)));
}
