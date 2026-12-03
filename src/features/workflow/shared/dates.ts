import dayjs from 'dayjs';
import advancedFormat from 'dayjs/plugin/advancedFormat';
import customParseFormat from 'dayjs/plugin/customParseFormat';
import isoWeek from 'dayjs/plugin/isoWeek';
import localizedFormat from 'dayjs/plugin/localizedFormat';
import weekOfYear from 'dayjs/plugin/weekOfYear';
import weekYear from 'dayjs/plugin/weekYear';

dayjs.extend(advancedFormat);
dayjs.extend(customParseFormat);
dayjs.extend(isoWeek);
dayjs.extend(localizedFormat);
dayjs.extend(weekOfYear);
dayjs.extend(weekYear);

export { dayjs };
export type Dayjs = dayjs.Dayjs;

/** Formats with a Moment-style token string. An empty format falls back to ISO date. */
export function formatDate(date: Date | Dayjs, format: string, fallback = 'YYYY-MM-DD'): string {
  return dayjs(date).format(format.trim() || fallback);
}

/** Strictly parses `text` with `format`; null when it does not match. */
export function parseDate(text: string, format: string): Dayjs | null {
  const d = dayjs(text, format, true);
  return d.isValid() ? d : null;
}
