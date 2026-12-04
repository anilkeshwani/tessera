/** The calendar pane without the DOM: month grid, keyboard movement, labels and dot sizes. */
import {
  addMonthsClamped, dateFromDay, dayFromDate, dayOf, quarterOf, startOfWeek, weekday, weekNumber, ymd, type WeekSystem,
} from '@/features/workflow/periodic/periodDates';

export const GRID_ROWS = 6;

export interface GridDay {
  day: number;
  /** 0 to 6 from the week's first day. */
  col: number;
  inMonth: boolean;
}

export interface GridWeek {
  start: number;
  week: number;
  weekYear: number;
  days: GridDay[];
}

/** Month index from year and month, so months compare and step as integers. */
export const monthIndex = (y: number, m: number) => y * 12 + m;
export const monthOf = (day: number) => {
  const { y, m } = ymd(day);
  return monthIndex(y, m);
};
export const monthYear = (index: number) => ({ y: Math.floor(index / 12), m: ((index % 12) + 12) % 12 });
export const firstOfMonth = (index: number) => {
  const { y, m } = monthYear(index);
  return dayOf(y, m, 1);
};

/** Six rows from the week that holds the 1st, so the pane never changes height between months. */
export function monthWeeks(month: number, ws: WeekSystem): GridWeek[] {
  const first = firstOfMonth(month);
  const start = startOfWeek(first, ws);
  const out: GridWeek[] = [];
  for (let r = 0; r < GRID_ROWS; r++) {
    const s = start + r * 7;
    const { week, weekYear } = weekNumber(s, ws);
    const days: GridDay[] = [];
    for (let c = 0; c < 7; c++) days.push({ day: s + c, col: c, inMonth: monthOf(s + c) === month });
    out.push({ start: s, week, weekYear, days });
  }
  return out;
}

export function gridContains(month: number, ws: WeekSystem, day: number): boolean {
  const start = startOfWeek(firstOfMonth(month), ws);
  return day >= start && day < start + GRID_ROWS * 7;
}

/** Keyboard focus: a day cell, or the week-number cell of the week starting on `day`. */
export interface Focus {
  day: number;
  onWeek: boolean;
}

/**
 * Where a key moves the focus. Left and Right run through the cells in reading order, week-number
 * cells included when they are shown, so every cell is reachable from one tab stop.
 * Returns null for keys the grid does not handle.
 */
export function moveFocus(f: Focus, key: string, shift: boolean, ws: WeekSystem, weekColumn: boolean): Focus | null {
  const col = (weekday(f.day) - ws.firstDay + 7) % 7;
  const start = startOfWeek(f.day, ws);
  switch (key) {
    case 'ArrowRight':
      if (f.onWeek) return { day: start, onWeek: false };
      if (col === 6 && weekColumn) return { day: f.day + 1, onWeek: true };
      return { day: f.day + 1, onWeek: false };
    case 'ArrowLeft':
      if (f.onWeek) return { day: start - 1, onWeek: false };
      if (col === 0 && weekColumn) return { day: f.day, onWeek: true };
      return { day: f.day - 1, onWeek: false };
    case 'ArrowDown':
      return { day: f.day + 7, onWeek: f.onWeek };
    case 'ArrowUp':
      return { day: f.day - 7, onWeek: f.onWeek };
    case 'PageDown':
      return { day: f.onWeek ? startOfWeek(addMonthsClamped(f.day, shift ? 12 : 1), ws) : addMonthsClamped(f.day, shift ? 12 : 1), onWeek: f.onWeek };
    case 'PageUp':
      return { day: f.onWeek ? startOfWeek(addMonthsClamped(f.day, shift ? -12 : -1), ws) : addMonthsClamped(f.day, shift ? -12 : -1), onWeek: f.onWeek };
    case 'Home':
      return { day: start, onWeek: false };
    case 'End':
      return { day: start + 6, onWeek: false };
    default:
      return null;
  }
}

/** The month to show after the focus moved from `prev` (shown) to `next`. */
export function monthForFocus(shown: number, next: Focus, ws: WeekSystem): number {
  if (!next.onWeek) return monthOf(next.day);
  if (gridContains(shown, ws, next.day) && (monthOf(next.day) === shown || monthOf(next.day + 6) === shown)) return shown;
  return next.day < firstOfMonth(shown) ? monthOf(next.day) : monthOf(next.day + 6);
}

/**
 * The grid's one tab stop must sit on a cell the grid shows. When the month, the week start or the
 * week column changed under it, the focus moves to today when today is in the month, else to the
 * same day of the shown month (clamped to its length).
 */
export function reconcileFocus(f: Focus, month: number, ws: WeekSystem, weekColumn: boolean, today: number): Focus {
  if (f.onWeek) {
    if (weekColumn && monthWeeks(month, ws).some((w) => w.start === f.day)) return f;
  } else if (monthOf(f.day) === month) return f;
  if (monthOf(today) === month) return { day: today, onWeek: false };
  const first = firstOfMonth(month);
  const length = firstOfMonth(month + 1) - first;
  return { day: first + Math.min(ymd(f.day).d, length) - 1, onWeek: false };
}

/** 0 for no note; 1, 2 or 3 by word count, so a long entry reads a little heavier than a stub. */
export function dotLevel(exists: boolean, words: number | undefined): 0 | 1 | 2 | 3 {
  if (!exists) return 0;
  if (words === undefined || words < 100) return 1;
  return words < 500 ? 2 : 3;
}

// ---- locale names ----

export interface Names {
  /** Weekday headers in grid order: short for display, long for screen readers. */
  weekdays: { short: string; narrow: string; long: string }[];
  months: string[];
  monthTitle(month: number): string;
  monthName(month: number): string;
  year(y: number): string;
  dayLong(day: number): string;
  dayNumber(day: number): string;
  dayHeading(day: number): string;
  number(n: number): string;
}

/** The locale when the runtime accepts it, else the runtime's default. */
function usableLocale(locale: string | undefined): string | undefined {
  try {
    return locale ? Intl.getCanonicalLocales(locale)[0] : undefined;
  } catch {
    return undefined;
  }
}

export function localeNames(requested: string | undefined, ws: WeekSystem): Names {
  const locale = usableLocale(requested);
  const mk = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...o, timeZone: 'UTC' });
  // Formatting UTC instants of day numbers keeps names independent of the local time zone.
  const utc = (day: number) => new Date(day * 86_400_000);
  const short = mk({ weekday: 'short' });
  const narrow = mk({ weekday: 'narrow' });
  const long = mk({ weekday: 'long' });
  const monthLong = mk({ month: 'long' });
  const standaloneMonth = mk({ month: 'long', year: 'numeric' });
  const dayLong = mk({ weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const heading = mk({ weekday: 'long', month: 'long', day: 'numeric' });
  const num = mk({ day: 'numeric' });
  const yearFmt = mk({ year: 'numeric' });
  const numFmt = new Intl.NumberFormat(locale, { useGrouping: false });
  // 2023-01-01 was a Sunday.
  const sunday = dayOf(2023, 0, 1);
  const weekdays = Array.from({ length: 7 }, (_, i) => {
    const d = utc(sunday + ((ws.firstDay + i) % 7));
    return { short: short.format(d), narrow: narrow.format(d), long: long.format(d) };
  });
  const months = Array.from({ length: 12 }, (_, m) => monthLong.format(utc(dayOf(2023, m, 1))));
  return {
    weekdays,
    months,
    monthTitle: (month) => standaloneMonth.format(utc(firstOfMonth(month))),
    monthName: (month) => months[monthYear(month).m],
    year: (y) => yearFmt.format(utc(dayOf(y, 0, 1))),
    dayLong: (day) => dayLong.format(utc(day)),
    dayNumber: (day) => num.format(utc(day)),
    dayHeading: (day) => heading.format(utc(day)),
    number: (n) => numFmt.format(n),
  };
}

export const quarterOfMonth = (month: number) => quarterOf(monthYear(month).m);

/** Milliseconds until the next local midnight, plus a little so the new day has surely begun. */
export function msUntilNextDay(now: Date): number {
  const next = dateFromDay(dayFromDate(now) + 1);
  return Math.max(1000, next.getTime() - now.getTime() + 250);
}
