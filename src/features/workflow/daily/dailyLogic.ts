import { joinPath, normalizePath } from '@/core/path';
import { dayjs, formatDate, parseDate, type Dayjs } from '../shared/dates';
import { dateFromDay, dayFromDate, ISO_WEEKS, type WeekSystem } from '../periodic/periodDates';
import { compileFormat, formatDay, parseDay } from '../periodic/periodFormat';

export interface DailyConfig {
  format: string;
  folder: string;
  /** How `w`, `ww` and `gggg` count weeks. ISO 8601 when missing. */
  weekSystem?: WeekSystem;
}

const DEFAULT_FORMAT = 'YYYY-MM-DD';

/** True when the periodic format engine reads the format; otherwise daily notes keep using dayjs. */
function engineReads(format: string): boolean {
  const c = compileFormat(format);
  return !c.unbalanced && !c.unsupported.length;
}

/** Note path (with ".md") for a date. The format may contain "/" to nest folders. */
export function dailyNotePath(date: Date | Dayjs, cfg: DailyConfig): string {
  const format = cfg.format.trim() || DEFAULT_FORMAT;
  const name = engineReads(format) ? formatDay(dayFromDate(dayjs(date).toDate()), format, cfg.weekSystem ?? ISO_WEEKS) : formatDate(date, format, DEFAULT_FORMAT);
  return normalizePath(joinPath(cfg.folder, name + '.md'));
}

/** The date a path names under the config, or null when the path is not a daily note. */
export function parseDailyPath(path: string, cfg: DailyConfig): Dayjs | null {
  const folder = normalizePath(cfg.folder);
  let rest = path;
  if (folder) {
    if (!path.startsWith(folder + '/')) return null;
    rest = path.slice(folder.length + 1);
  }
  if (!/\.md$/i.test(rest)) return null;
  rest = rest.slice(0, -3);
  const format = cfg.format.trim() || DEFAULT_FORMAT;
  if (!engineReads(format)) return parseDate(rest, format);
  const day = parseDay(rest, format, cfg.weekSystem ?? ISO_WEEKS);
  return day === null ? null : dayjs(dateFromDay(day));
}

/** Map of "YYYY-MM-DD" to path for every daily note among `paths`. */
export function indexDailyNotes(paths: Iterable<string>, cfg: DailyConfig): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of paths) {
    const d = parseDailyPath(p, cfg);
    if (d) out.set(d.format('YYYY-MM-DD'), p);
  }
  return out;
}

/** The existing day nearest to `from` in the given direction ("YYYY-MM-DD" keys), or null. */
export function adjacentDay(days: Iterable<string>, from: string, dir: -1 | 1): string | null {
  let best: string | null = null;
  for (const d of days) {
    if (dir < 0 ? d < from : d > from) {
      if (best === null || (dir < 0 ? d > best : d < best)) best = d;
    }
  }
  return best;
}

export interface CalendarCell {
  date: Dayjs;
  key: string;
  inMonth: boolean;
}

export interface CalendarWeek {
  /** ISO week number of the week's Thursday. */
  weekNumber: number;
  days: CalendarCell[];
}

/** Six rows of seven days covering `month`, starting on Monday or Sunday. */
export function monthGrid(month: Dayjs, weekStart: 0 | 1): CalendarWeek[] {
  const first = month.startOf('month');
  const offset = (first.day() - weekStart + 7) % 7;
  const start = first.subtract(offset, 'day');
  const weeks: CalendarWeek[] = [];
  for (let w = 0; w < 6; w++) {
    const days: CalendarCell[] = [];
    for (let i = 0; i < 7; i++) {
      const date = start.add(w * 7 + i, 'day');
      days.push({ date, key: date.format('YYYY-MM-DD'), inMonth: date.month() === first.month() });
    }
    weeks.push({ weekNumber: days[3].date.isoWeek(), days });
  }
  return weeks;
}

export { dayjs };
