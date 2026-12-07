import { afterEach, describe, expect, it, vi } from 'vitest';
import { monthOf, monthWeeks } from '@/features/panes/calendar/calendarModel';
import { dayFromDate, dayKey, dayOf, weekSystemFor } from '@/features/workflow/periodic/periodDates';
import { CalendarIndex, calendarDate, calendarEntry, timedBlocks, weekBars } from '@/features/bases/calendarEntries';
import { editCalendarEntry, moveDate } from '@/features/bases/calendarEdits';
import { parseBase, serializeBase } from '@/features/bases/engine';
import { editTessera, layoutOf, tesseraOptions } from '@/features/bases/viewOptions';

afterEach(() => vi.unstubAllEnvs());

describe('database calendar entries', () => {
  it('keeps dates literal and puts timestamps on the local day', () => {
    vi.stubEnv('TZ', 'America/New_York');
    expect(calendarDate('2026-03-08')).toEqual({ day: dayOf(2026, 2, 8), time: null });
    expect(calendarDate('2026-03-08T01:30:00Z')?.day).toBe(dayOf(2026, 2, 7));
    expect(calendarDate('2026-02-31')).toBeNull();
    expect(calendarDate('2026-03-08T02:30')).toBeNull();
    expect(calendarDate('2026-11-01T01:30:00-04:00')?.time?.getHours()).toBe(1);
    expect(calendarDate('2026-11-01T01:30:00-05:00')?.time?.getHours()).toBe(1);
  });

  it('clips multi-day bars at week and month boundaries', () => {
    const index = new CalendarIndex<string>();
    const entry = calendarEntry('Exhibit', 0, '2026-04-28', '2026-05-06');
    index.set('Exhibit', entry);
    expect(index.day(dayOf(2026, 3, 27))).toEqual([]);
    expect(index.day(dayOf(2026, 4, 6))).toEqual([entry]);
    expect(index.day(dayOf(2026, 4, 7))).toEqual([]);
    const month = monthOf(dayOf(2026, 4, 1));
    for (const start of ['monday', 'sunday', 'saturday']) {
      const [first, second] = monthWeeks(month, weekSystemFor(start));
      const weeks = [first, second].map((week) => {
        const days = week.days.map(({ day }) => day);
        return weekBars(days, days.map((day) => index.day(day)), 3, index.compare).bars[0];
      });
      expect(weeks[0].last).toBe(6);
      expect(weeks[1].first).toBe(0);
      expect(weeks[1].entry).toBe(entry);
    }
  });

  it('updates the affected day buckets and undated rows in place', () => {
    const index = new CalendarIndex<string>();
    const day = dayOf(2026, 2, 8);
    const span = calendarEntry('Long exhibit', 1, '2024-01-01', '2035-01-01');
    const early = calendarEntry('Talk', 0, '2026-03-08', null);
    index.set('span', span);
    index.set('talk', early);
    expect(index.day(day)).toEqual([early, span]);
    expect(index.period([day, day + 1]).size).toBe(2);
    const unrelated = index.day(day + 10);
    const undated = calendarEntry('Talk', 0, null, null);
    index.set('talk', undated);
    expect(index.day(day)).toEqual([span]);
    expect(index.day(day + 10)).toBe(unrelated);
    expect(index.undated()).toEqual([undated]);
    index.set('talk', early);
    expect(index.undatedCount).toBe(0);
    index.set('span');
    expect(index.day(day)).toEqual([early]);
    expect(index.day(day + 10)).toEqual([]);
  });

  it('counts hidden cards and assigns overlap columns only across intersecting timed entries', () => {
    const slot = (name: string, rank: number, start: string, end: string) =>
      calendarEntry(name, rank, '2026-05-14T' + start, '2026-05-14T' + end);
    const entries = [
      slot('One', 0, '09:00', '11:00'), slot('Two', 1, '09:00', '10:00'),
      slot('Three', 2, '10:00', '10:30'), slot('Four', 3, '11:00', '11:45'),
    ];
    const day = dayOf(2026, 4, 14);
    const packed = weekBars([day], [entries], 3, (a, b) => a.rank - b.rank);
    expect(packed.bars.map((bar) => bar.entry.row)).toEqual(['One', 'Two', 'Three']);
    expect(packed.hidden).toEqual([1]);
    expect(timedBlocks(day, entries).map(({ column, columns }) => [column, columns])).toEqual([[0, 2], [1, 2], [1, 2], [0, 1]]);
    const overnight = calendarEntry('Overnight', 1, '2026-05-14T23:00', '2026-05-15T00:00');
    expect(overnight.last).toBe(day);
  });

  it('moves by local days through daylight saving, preserves time and resizes through midnight', () => {
    vi.stubEnv('TZ', 'America/New_York');
    const start = '2026-03-07T09:15:30-05:00';
    const end = '2026-03-07T10:00:30-05:00';
    const entry = calendarEntry('Breakfast', 0, start, end);
    const next = dayOf(2026, 2, 8);
    const options = { start: { key: 'from', raw: start, timed: true }, end: { key: 'to', raw: end, timed: true, writable: true } };
    const moved = editCalendarEntry(entry, 'move', { day: next }, options);
    expect(moved).toEqual({ from: '2026-03-08T08:15:30-05:00', to: '2026-03-08T09:00:30-05:00' });
    expect(calendarDate(moved.from)?.time?.getHours()).toBe(9);
    expect(editCalendarEntry(entry, 'end', { day: entry.start!.day, minute: 1440 }, options).to).toBe('2026-03-08T00:00:00-05:00');
    expect(editCalendarEntry(entry, 'end', { day: entry.start!.day, minute: 500 }, options)).toEqual({});
    const noEnd = calendarEntry('Breakfast', 0, '2026-03-08T09:00', null);
    expect(editCalendarEntry(noEnd, 'end', { day: next, minute: 585 }, {
      start: { key: 'from', raw: '2026-03-08T09:00', timed: true },
      end: { key: 'to', raw: undefined, timed: false, writable: true },
    })).toEqual({ to: '2026-03-08T09:45' });
    expect(moveDate(null, { day: next, minute: 150 }, true)).toBe('2026-03-08T03:30');
    expect(dayKey(dayFromDate(new Date(2026, 2, 8, 12)))).toBe('2026-03-08');
  });

  it('round trips calendar options, other custom layouts and unknown keys', () => {
    const text = '# Project dates\nviews:\n  - type: calendar\n    name: Work\n    external: [preserve]\n    tessera:\n      calendar: { date: note.start, extra: 12 }\n  - type: outside-plugin\n    name: Archive\n    fields: { private: true }\n';
    const parsed = parseBase(text);
    expect(layoutOf(parsed.views[0])).toBe('calendar');
    editTessera(parsed.views[0], (options) => { options.calendar = { ...options.calendar, mode: 'agenda' }; });
    const output = serializeBase(parsed, text);
    const restored = parseBase(output);
    expect(output).toContain('# Project dates');
    expect(restored.views[0].external).toEqual(['preserve']);
    expect(tesseraOptions(restored.views[0]).calendar).toEqual({ date: 'note.start', extra: 12, mode: 'agenda' });
    expect(restored.views[1]).toEqual(parsed.views[1]);
  });
});
