import type { Settings } from '@/core/settings';
import { dayjs, formatDate, parseDate } from '@/features/workflow/shared/dates';

export type DatePreferences = Pick<Settings['editor'], 'dateFormat' | 'dateTimeFormat' | 'relativeDates'>;
export const DATE_PRESETS = ['', 'YYYY-MM-DD', 'D MMM YYYY', 'MMM D, YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY'];
export const DATE_TIME_PRESETS = DATE_PRESETS.map((p) => p ? `${p} HH:mm` : '');
export const DATE_EXAMPLE = new Date(2026, 11, 4, 14, 30);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const SYSTEM_DATE = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'numeric', day: 'numeric' });
const SYSTEM_TIME = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const systemPattern = (withTime: boolean) => (withTime ? SYSTEM_TIME : SYSTEM_DATE).formatToParts(new Date(2026, 0, 4, 9, 5)).map((p) => {
  const fields: Record<string, string> = { year: 'YYYY', month: p.value.length === 2 ? 'MM' : 'M', day: p.value.length === 2 ? 'DD' : 'D',
    hour: (SYSTEM_TIME.resolvedOptions().hour12 ? 'h' : 'H').repeat(p.value.length === 2 ? 2 : 1), minute: 'mm', dayPeriod: p.value === p.value.toLowerCase() ? 'a' : 'A' };
  return fields[p.type] ?? `[${p.value.replace(/\s/g, ' ')}]`;
}).join('');

export function parseIsoDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string') return null;
  const pattern = ISO_DATE.test(value) ? 'YYYY-MM-DD' : ISO_TIME.test(value) ? 'YYYY-MM-DDTHH:mm' : null;
  return pattern ? parseDate(value, pattern)?.toDate() ?? null : null;
}

export function isoDate(date: Date, withTime = false): string {
  return formatDate(date, withTime ? 'YYYY-MM-DDTHH:mm' : 'YYYY-MM-DD');
}

export function datePattern(prefs: DatePreferences, withTime: boolean): string {
  return (withTime ? prefs.dateTimeFormat : prefs.dateFormat) || '';
}

export function validateDatePattern(pattern: string, withTime = false): string | null {
  if (!pattern.trim()) return 'Enter a date pattern.';
  if (pattern.length > 100) return 'Use at most 100 characters.';
  const tokens = pattern.replace(/\[[^\[\]]*\]/g, '');
  if (/[\[\]]/.test(tokens)) return 'Close literal text with a matching bracket.';
  if (/[A-Za-z]/.test(tokens.replace(/YYYY|MMMM|MMM|MM|M|DD|D|HH|H|hh|h|mm|m|A|a/g, ''))) return 'Use date and time tokens, with literal text in [brackets].';
  if (!tokens.includes('YYYY') || !tokens.includes('M') || !tokens.includes('D')) return 'Include YYYY, a month and a day.';
  if (withTime && (!/[Hh]/.test(tokens) || !tokens.includes('m'))) return 'Include hours and minutes, for example HH:mm.';
  if (!withTime && /[HhmaA]/.test(tokens)) return 'Use time tokens in the date and time format.';
  if (tokens.includes('h') && !/[Aa]/.test(tokens)) return 'Use A or a with 12-hour time.';
  for (const sample of [DATE_EXAMPLE, new Date(2028, 1, 29, 0, 5), new Date(2026, 0, 9, 23, 59)]) {
    const text = formatDate(sample, pattern);
    const back = parseDate(text, pattern);
    if (!back || isoDate(back.toDate(), withTime) !== isoDate(sample, withTime)) return 'This pattern cannot read back the complete date.';
  }
  return null;
}

export function fullDate(value: unknown, withTime: boolean, prefs: DatePreferences): string {
  const date = parseIsoDate(value);
  if (!date) return value == null ? '' : String(value);
  const pattern = datePattern(prefs, withTime);
  if (pattern) return formatDate(date, pattern);
  return (withTime ? SYSTEM_TIME : SYSTEM_DATE).format(date);
}

export function relativeDate(date: Date, now: Date): string | null {
  // Calendar-day subtraction stays correct through 23-hour and 25-hour days.
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  const delta = day(date) - day(now);
  if (Math.abs(delta) > 7) return null;
  if (delta === 0) return 'today';
  if (delta === -1) return 'yesterday';
  if (delta === 1) return 'tomorrow';
  return delta < 0 ? `${-delta} days ago` : `in ${delta} days`;
}

export function displayDate(value: unknown, withTime: boolean, prefs: DatePreferences, now = new Date()): string {
  const date = parseIsoDate(value);
  const relative = prefs.relativeDates && date ? relativeDate(date, now) : null;
  return relative ? withTime ? `${relative}, ${dayjs(date).format('HH:mm')}` : relative : fullDate(value, withTime, prefs);
}

export function parseDisplayedDate(text: string, withTime: boolean, prefs: DatePreferences): Date | null {
  const input = text.trim();
  const iso = parseIsoDate(input);
  if (iso) return iso;
  const pattern = datePattern(prefs, withTime);
  return parseDate(input.replace(/\s/g, ' '), pattern || systemPattern(withTime))?.toDate() ?? null;
}
