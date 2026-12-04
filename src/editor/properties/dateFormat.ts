import type { Settings } from '@/core/settings';
import { dayjs, formatDate, parseDate } from '@/features/workflow/shared/dates';

export type DatePreferences = Pick<Settings['editor'], 'dateFormat' | 'dateTimeFormat' | 'relativeDates'>;
export const DATE_PRESETS = ['', 'YYYY-MM-DD', 'D MMM YYYY', 'MMM D, YYYY', 'DD/MM/YYYY', 'MM/DD/YYYY'];
export const DATE_TIME_PRESETS = DATE_PRESETS.map((p) => p ? `${p} HH:mm` : '');
export const DATE_EXAMPLE = new Date(2026, 11, 4, 14, 30);
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const SYSTEM_DATE = new Intl.DateTimeFormat(undefined, { calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: 'numeric', day: 'numeric' });
const SYSTEM_TIME = new Intl.DateTimeFormat(undefined, { calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function parseSystemDate(text: string, withTime: boolean): Date | null {
  const formatter = withTime ? SYSTEM_TIME : SYSTEM_DATE;
  const pattern = formatter.formatToParts(DATE_EXAMPLE).map((part) => {
    if (part.type === 'dayPeriod') return '(?<dayPeriod>.+?)';
    if (['year', 'month', 'day', 'hour', 'minute'].includes(part.type)) return `(?<${part.type}>\\d{1,4})`;
    return part.value.replace(/\s/g, ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  const fields = new RegExp(`^${pattern}$`).exec(text)?.groups;
  if (!fields) return null;
  let hour = Number(fields.hour ?? 0);
  const cycle = formatter.resolvedOptions().hourCycle;
  if (fields.dayPeriod) {
    const periods = [0, 12].map((h) => formatter.formatToParts(new Date(2026, 0, 4, h)).find((p) => p.type === 'dayPeriod')?.value.replace(/\s/g, ' '));
    const half = periods.indexOf(fields.dayPeriod);
    if (half < 0 || hour < (cycle === 'h11' ? 0 : 1) || hour > (cycle === 'h11' ? 11 : 12)) return null;
    hour = hour % 12 + half * 12;
  } else if (cycle === 'h24') {
    if (hour < 1 || hour > 24) return null;
    hour %= 24;
  }
  const pad = (s: string) => s.padStart(2, '0');
  return parseIsoDate(`${fields.year.padStart(4, '0')}-${pad(fields.month)}-${pad(fields.day)}${withTime ? `T${pad(String(hour))}:${pad(fields.minute)}` : ''}`);
}

export function parseIsoDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== 'string') return null;
  const m = ISO_DATE.exec(value.trim());
  if (!m) return null;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map((part) => Number(part ?? 0));
  const ms = Number((m[7] ?? '').slice(0, 3).padEnd(3, '0'));
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, ms);
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  const zone = m[8];
  if (zone && zone !== 'Z') {
    const hours = Number(zone.slice(1, 3)), minutes = Number(zone.slice(-2));
    if (hours > 23 || minutes > 59) return null;
    date.setTime(date.getTime() - (zone[0] === '-' ? -1 : 1) * (hours * 60 + minutes) * 60_000);
  } else if (!zone) {
    date.setFullYear(year, month - 1, day);
    date.setHours(hour, minute, second, ms);
    if (date.getMonth() !== month - 1 || date.getDate() !== day || date.getHours() !== hour || date.getMinutes() !== minute) return null;
  }
  return date;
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
  const normalized = input.replace(/\s/g, ' ');
  return pattern ? parseDate(normalized, pattern)?.toDate() ?? null : parseSystemDate(normalized, withTime);
}
