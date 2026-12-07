import { parseIsoDate } from '@/editor/properties/dateFormat';
import { dayFromDate, parseDayKey, type WeekStartSetting } from '@/features/workflow/periodic/periodDates';

export type CalendarMode = 'month' | 'week' | 'day' | 'agenda';

export interface CalendarOptions {
  date?: string;
  end?: string;
  fields?: string[];
  color?: string;
  weekStart?: WeekStartSetting;
  weekends?: boolean;
  weekNumbers?: boolean;
  mode?: CalendarMode;
  day?: string;
}

export interface CalendarDate {
  day: number;
  time: Date | null;
}

export const minutesOf = (date: Date) =>
  date.getHours() * 60 + date.getMinutes() + (date.getSeconds() + date.getMilliseconds() / 1000) / 60;

export function calendarDate(value: unknown): CalendarDate | null {
  if (typeof value === 'string' && value.trim().length === 10) {
    const day = parseDayKey(value.trim());
    return day === null ? null : { day, time: null };
  }
  const time = parseIsoDate(value);
  return time ? { day: dayFromDate(time), time } : null;
}

export interface CalendarEntry<Row> {
  row: Row;
  start: CalendarDate | null;
  end: CalendarDate | null;
  last: number;
  rank: number;
}

export function calendarEntry<Row>(row: Row, rank: number, from: unknown, to: unknown): CalendarEntry<Row> {
  const start = calendarDate(from);
  const end = calendarDate(to);
  const validEnd = start && end && (start.time && end.time ? end.time > start.time : end.day >= start.day) ? end : null;
  const exclusive = !!start?.time && !!validEnd?.time && minutesOf(validEnd.time) === 0;
  const last = start ? Math.max(start.day, validEnd ? validEnd.day - Number(exclusive) : start.day) : 0;
  return { row, start, end: validEnd, last, rank };
}

/** Long spans use aligned power-of-two blocks, so one note can cover years without one bucket per day. */
export class CalendarIndex<Row> {
  private readonly entries = new Map<string, CalendarEntry<Row>>();
  private readonly levels: Map<number, Set<CalendarEntry<Row>>>[] = [];
  private readonly cache = new Map<number, CalendarEntry<Row>[]>();
  private readonly missing = new Map<string, CalendarEntry<Row>>();
  private sortedMissing: CalendarEntry<Row>[] | undefined;

  constructor(readonly compare: (a: CalendarEntry<Row>, b: CalendarEntry<Row>) => number = (a, b) => a.rank - b.rank) {}

  private changeBlocks(entry: CalendarEntry<Row>, add: boolean) {
    let day = entry.start!.day;
    let remaining = entry.last - day + 1;
    while (remaining > 0) {
      let level = Math.floor(Math.log2(remaining));
      while (day % (2 ** level)) level--;
      const buckets = this.levels[level] ?? (this.levels[level] = new Map());
      if (add) {
        let bucket = buckets.get(day);
        if (!bucket) buckets.set(day, (bucket = new Set()));
        bucket.add(entry);
      } else {
        const bucket = buckets.get(day);
        if (bucket?.delete(entry) && !bucket.size) buckets.delete(day);
      }
      const length = 2 ** level;
      for (const cached of this.cache.keys()) {
        if (cached >= day && cached < day + length) this.cache.delete(cached);
      }
      day += length;
      remaining -= length;
    }
  }

  set(path: string, entry?: CalendarEntry<Row>): void {
    const old = this.entries.get(path);
    if (old?.start) this.changeBlocks(old, false);
    else if (this.missing.delete(path)) this.sortedMissing = undefined;
    if (!entry) {
      this.entries.delete(path);
      return;
    }
    this.entries.set(path, entry);
    if (entry.start) this.changeBlocks(entry, true);
    else {
      this.missing.set(path, entry);
      this.sortedMissing = undefined;
    }
  }

  day(day: number): CalendarEntry<Row>[] {
    const cached = this.cache.get(day);
    if (cached) return cached;
    const entries: CalendarEntry<Row>[] = [];
    for (let i = 0; i < this.levels.length; i++) {
      const length = 2 ** i;
      const bucket = this.levels[i]?.get(Math.floor(day / length) * length);
      if (bucket) for (const entry of bucket) entries.push(entry);
    }
    entries.sort(this.compare);
    if (this.cache.size >= 84) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(day, entries);
    return entries;
  }

  period(days: number[]): Set<CalendarEntry<Row>> {
    const buckets = new Set<Set<CalendarEntry<Row>>>();
    for (const day of days) {
      for (let i = 0; i < this.levels.length; i++) {
        const length = 2 ** i;
        const bucket = this.levels[i]?.get(Math.floor(day / length) * length);
        if (bucket) buckets.add(bucket);
      }
    }
    const entries = new Set<CalendarEntry<Row>>();
    for (const bucket of buckets) for (const entry of bucket) entries.add(entry);
    return entries;
  }

  get undatedCount() { return this.missing.size; }

  undated(): CalendarEntry<Row>[] {
    return this.sortedMissing ??= [...this.missing.values()].sort(this.compare);
  }
}

export interface WeekBar<Row> {
  entry: CalendarEntry<Row>;
  first: number;
  last: number;
  lane: number;
}

export function weekBars<Row>(
  days: number[], lists: CalendarEntry<Row>[][], lanes: number, compare: CalendarIndex<Row>['compare'],
): { bars: WeekBar<Row>[]; hidden: number[] } {
  const heads = lists.map(() => 0);
  const hidden = lists.map((list) => list.length);
  const occupied = Array<number>(lanes).fill(0);
  const counts = [...heads];
  const seen = new Set<CalendarEntry<Row>>();
  const bars: WeekBar<Row>[] = [];
  // Only the heads of the sorted day lists can claim the next free slot.
  for (;;) {
    let next: CalendarEntry<Row> | undefined;
    let col = -1;
    for (let i = 0; i < lists.length; i++) {
      if (counts[i] === lanes) continue;
      const list = lists[i];
      while (list[heads[i]] && seen.has(list[heads[i]])) heads[i]++;
      const entry = list[heads[i]];
      if (entry && (!next || compare(entry, next) < 0)) {
        next = entry;
        col = i;
      }
    }
    if (!next) break;
    seen.add(next);
    heads[col]++;
    let first = col;
    let last = col;
    while (first > 0 && days[first - 1] >= next.start!.day) first--;
    while (last + 1 < days.length && days[last + 1] <= next.last) last++;
    const mask = ((1 << (last - first + 1)) - 1) << first;
    const lane = occupied.findIndex((bits) => !(bits & mask));
    if (lane < 0) continue;
    occupied[lane] |= mask;
    bars.push({ entry: next, first, last, lane });
    for (let i = first; i <= last; i++) {
      counts[i]++;
      hidden[i]--;
    }
  }
  return { bars, hidden };
}

export interface TimedBlock<Row> {
  entry: CalendarEntry<Row>;
  start: number;
  end: number;
  column: number;
  columns: number;
}

export function timedBlocks<Row>(day: number, entries: CalendarEntry<Row>[]): TimedBlock<Row>[] {
  const blocks: TimedBlock<Row>[] = [];
  for (const entry of entries) {
    if (!entry.start?.time) continue;
    const start = entry.start.day === day ? minutesOf(entry.start.time) : 0;
    const end = entry.end
      ? entry.end.day === day && entry.end.time ? minutesOf(entry.end.time) : 1440
      : start + 30;
    blocks.push({ entry, start, end: Math.min(1440, Math.max(start + 15, end)), column: 0, columns: 1 });
  }
  blocks.sort((a, b) => a.start - b.start);
  const ends = [...blocks].sort((a, b) => a.end - b.end);
  const free: number[] = [];
  let release = 0;
  let columns = 0;
  let first = 0;
  let until = 0;
  const finish = (end: number) => {
    for (let i = first; i < end; i++) blocks[i].columns = columns;
  };
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    while (ends[release] && ends[release].end <= block.start) free.push(ends[release++].column);
    if (block.start >= until) {
      finish(i);
      first = i;
      columns = 0;
      free.length = 0;
    }
    block.column = free.pop() ?? columns++;
    until = Math.max(until, block.end);
  }
  finish(blocks.length);
  return blocks;
}
