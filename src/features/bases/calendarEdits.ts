import { dateFromDay, dayFromDate, dayKey } from '@/features/workflow/periodic/periodDates';
import { minutesOf, type CalendarDate, type CalendarEntry } from './calendarEntries';
import { p2 } from './values';

export type DateEdit = 'move' | 'start' | 'end';
export type CalendarTarget = { day: number; minute?: number };

export function dateAt(day: number, minute: number): Date {
  const date = dateFromDay(day);
  const whole = Math.floor(minute);
  date.setHours(0, whole, 0, Math.round((minute - whole) * 60_000));
  return date;
}

export function moveDate(value: CalendarDate | null, target: CalendarTarget, timed: boolean, raw?: unknown): string {
  if (!timed) return dayKey(target.day);
  const original = value?.time;
  const clock = dateAt(target.day, target.minute ?? (original ? original.getHours() * 60 + original.getMinutes() : 9 * 60));
  const source = typeof raw === 'string' ? raw.trim() : '';
  if (target.minute === undefined && original) clock.setSeconds(original.getSeconds(), original.getMilliseconds());
  if (/Z$/i.test(source)) {
    const precision = /\.\d+Z$/i.test(source) ? 24 : /:\d{2}:\d{2}Z$/i.test(source) ? 19 : 16;
    const iso = clock.toISOString();
    return precision === 24 ? iso : iso.slice(0, precision) + 'Z';
  }
  const offset = /([+-])(\d{2}):?(\d{2})$/.exec(source.slice(10));
  const tail = (date: Date, utc: boolean) => {
    const hour = utc ? date.getUTCHours() : date.getHours();
    const minute = utc ? date.getUTCMinutes() : date.getMinutes();
    const second = utc ? date.getUTCSeconds() : date.getSeconds();
    const fraction = utc ? date.getUTCMilliseconds() : date.getMilliseconds();
    const match = /:\d{2}:\d{2}(\.\d+)?/.exec(source);
    return `T${p2(hour)}:${p2(minute)}${match ? ':' + p2(second) : ''}${match?.[1] ? '.' + String(fraction).padStart(3, '0').slice(0, match[1].length - 1) : ''}`;
  };
  if (offset) {
    const shifted = new Date(clock.getTime() + (offset[1] === '-' ? -1 : 1) * (+offset[2] * 60 + +offset[3]) * 60_000);
    return shifted.toISOString().slice(0, 10) + tail(shifted, true) + offset[0];
  }
  return dayKey(dayFromDate(clock)) + tail(clock, false);
}

export function editCalendarEntry<Row>(entry: CalendarEntry<Row>, action: DateEdit, target: CalendarTarget, options: {
  start: { key: string; raw: unknown; timed: boolean };
  end?: { key: string; raw: unknown; timed: boolean; writable: boolean };
}): Record<string, string> {
  const { start, end } = entry;
  const output: Record<string, string> = {};
  const startTimed = start ? !!start.time : options.start.timed;
  const timeResize = startTimed && action === 'end' && target.minute !== undefined;
  const endTimed = timeResize || (end ? !!end.time : !!options.end?.timed);
  const valid = (from: CalendarTarget, to: CalendarTarget) =>
    from.day < to.day || (from.day === to.day && (!startTimed || !endTimed || (from.minute ?? 0) < (to.minute ?? 1440)));
  const existing = (value: CalendarDate): CalendarTarget => ({
    day: value.day,
    minute: value.time ? value.time.getHours() * 60 + value.time.getMinutes() : undefined,
  });
  const offsetTarget = (day: number, minute: number): CalendarTarget => ({
    day: day + Math.floor(minute / 1440), minute: (minute % 1440 + 1440) % 1440,
  });
  if (action === 'move') {
    if (end && start) {
      if (!options.end?.writable) return output;
      const nextEnd = { day: end.day + target.day - start.day } as CalendarTarget;
      if (end.time && start.time && target.minute !== undefined) {
        const duration = end.time.getTime() - start.time.getTime();
        const shifted = new Date(dateAt(target.day, target.minute).getTime() + duration);
        nextEnd.day = dayFromDate(shifted);
        nextEnd.minute = minutesOf(shifted);
      }
      output[options.end.key] = moveDate(end, nextEnd, endTimed, options.end.raw);
    }
    output[options.start.key] = moveDate(start, target, startTimed, options.start.raw);
  } else if (action === 'start' && start && end) {
    const from = { ...existing(start), ...target };
    if (valid(from, existing(end))) output[options.start.key] = moveDate(start, target, startTimed, options.start.raw);
  } else if (action === 'end' && start && options.end?.writable) {
    const to = { ...(end ? existing(end) : { day: target.day, minute: undefined }), ...target };
    const adjusted = to.minute === undefined ? to : offsetTarget(to.day, to.minute);
    if (valid(existing(start), adjusted)) output[options.end.key] = moveDate(end, target, endTimed, options.end.raw);
  }
  return output;
}
