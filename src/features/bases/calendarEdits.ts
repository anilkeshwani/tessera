import { dateFromDay, dayFromDate, dayKey } from '@/features/workflow/periodic/periodDates';
import { calendarEntry, minutesOf, type CalendarDate, type CalendarEntry } from './calendarEntries';
import { p2 } from './values';

export type DateEdit = 'move' | 'start' | 'end';
export type CalendarTarget = { day: number; minute?: number };

function normalize(day: number, minute: number): Required<CalendarTarget> {
  return { day: day + Math.floor(minute / 1440), minute: (minute % 1440 + 1440) % 1440 };
}

function dateAt(target: Required<CalendarTarget>): Date {
  const date = dateFromDay(target.day);
  const ms = Math.round(target.minute * 60_000);
  date.setHours(0, 0, 0, ms);
  if (dayFromDate(date) !== target.day || Math.round(minutesOf(date) * 60_000) !== ms) {
    throw new RangeError('This time does not exist on that day in your time zone.');
  }
  return date;
}

export function moveDate(value: CalendarDate | null, target: CalendarTarget, timed: boolean, raw?: unknown): string {
  if (!timed) return dayKey(target.day);
  const original = value?.time;
  const minute = target.minute ?? (original ? minutesOf(original) : 9 * 60);
  const clock = original && target.day === value?.day && minute === minutesOf(original)
    ? original : dateAt(normalize(target.day, minute));
  const format = original && typeof raw === 'string'
    ? /^\d{4}-\d{2}-\d{2}([T ])\d{2}:\d{2}(?:(:\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(raw.trim())
    : null;
  const zone = format?.[4] ?? '';
  const offset = zone && zone !== 'Z' ? (zone[0] === '-' ? -1 : 1) * (+zone.slice(1, 3) * 60 + +zone.slice(-2)) : 0;
  const zoned = zone ? new Date(clock.getTime() + offset * 60_000) : clock;
  const iso = zone ? zoned.toISOString() : null;
  const day = iso ? iso.slice(0, 10) : dayKey(dayFromDate(zoned));
  const hhmm = iso ? iso.slice(11, 16) : `${p2(zoned.getHours())}:${p2(zoned.getMinutes())}`;
  const seconds = format?.[2] ? ':' + (iso ? iso.slice(17, 19) : p2(zoned.getSeconds())) : '';
  const originalFraction = format?.[3];
  const ms = iso ? iso.slice(20, 23) : String(zoned.getMilliseconds()).padStart(3, '0');
  const rest = original && original.getMilliseconds() === clock.getMilliseconds() ? originalFraction?.slice(3) : '';
  const fraction = originalFraction ? '.' + (ms + (rest ?? '')).padEnd(originalFraction.length, '0').slice(0, originalFraction.length) : '';
  return day + (format?.[1] ?? 'T') + hhmm + seconds + fraction + zone;
}

export function editCalendarEntry<Row>(entry: CalendarEntry<Row>, action: DateEdit, target: CalendarTarget, options: {
  start: { key: string; raw: unknown; timed: boolean };
  end?: { key: string; raw: unknown; timed: boolean; writable: boolean };
}): Record<string, string> {
  const { start, end } = entry;
  const first = options.start;
  const last = options.end;
  if (Array.isArray(first.raw) || Array.isArray(last?.raw) || (end && !last?.writable)) return {};
  const output: Record<string, string> = {};
  const startTimed = start ? !!start.time : first.timed;
  const endTimed = end ? !!end.time : !!last?.timed || (startTimed && target.minute !== undefined);
  if (action === 'move' || (action === 'start' && start && end)) {
    output[first.key] = moveDate(start, target, startTimed, first.raw);
  }
  if (action === 'move' && start && end) {
    if (!last) return {};
    const nextEnd: CalendarTarget = { day: end.day + target.day - start.day };
    if (end.time && start.time && target.minute !== undefined) {
      nextEnd.minute = minutesOf(end.time) + target.minute - minutesOf(start.time);
    }
    output[last.key] = moveDate(end, nextEnd, endTimed, last.raw);
  } else if (action === 'end' && start && last?.writable) {
    output[last.key] = moveDate(end, target, endTimed, last.raw);
  }
  // Check the serialized values because a property's precision and zone affect its actual endpoint.
  if (last && (end || output[last.key])) {
    const from = output[first.key] ?? start?.time ?? (start && dayKey(start.day));
    const to = output[last.key] ?? end?.time ?? (end && dayKey(end.day));
    if (!calendarEntry(entry.row, entry.rank, from, to).end) return {};
  }
  return output;
}
