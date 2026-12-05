import { afterAll, describe, expect, it } from 'vitest';
import { dotLevel, localeNames, monthForFocus, monthIndex, monthWeeks, moveFocus, msUntilNextDay, reconcileFocus, type Focus } from '@/features/panes/calendar/calendarModel';
import { dayKey, ISO_WEEKS, parseDayKey, type WeekSystem } from '@/features/workflow/periodic/periodDates';
import { calendarPrefs } from '@/features/workflow/periodic/config';
import type { App } from '@/core/app';

const D = (k: string) => parseDayKey(k)!;
const SUNDAY: WeekSystem = { firstDay: 0, minDays: 1 };
const SATURDAY: WeekSystem = { firstDay: 6, minDays: 1 };
const DEC_2026 = monthIndex(2026, 11);

it('hides week numbers by default and preserves an explicit preference', () => {
  for (const value of [undefined, null, 'true', false, true]) {
    const app = { settings: { data: () => ({ weekNumbers: value }) } } as unknown as App;
    expect(calendarPrefs(app).weekNumbers).toBe(value === true);
  }
});

describe('month grid', () => {
  it('has six rows from the week that holds the 1st, with week numbers', () => {
    const weeks = monthWeeks(DEC_2026, ISO_WEEKS);
    expect(weeks).toHaveLength(6);
    expect(dayKey(weeks[0].start)).toBe('2026-11-30');
    expect(weeks.map((w) => w.week)).toEqual([49, 50, 51, 52, 53, 1]);
    expect(weeks[5].weekYear).toBe(2027);
    expect(weeks.flatMap((w) => w.days).filter((d) => d.inMonth)).toHaveLength(31);
    expect(weeks[0].days[0].inMonth).toBe(false);
  });
  it('starts on Sunday or Saturday when set', () => {
    expect(dayKey(monthWeeks(DEC_2026, SUNDAY)[0].start)).toBe('2026-11-29');
    expect(dayKey(monthWeeks(DEC_2026, SATURDAY)[0].start)).toBe('2026-11-28');
    // The Sunday week that holds 2027-01-01 is week 1 of 2027.
    expect(monthWeeks(DEC_2026, SUNDAY).map((w) => `${w.weekYear}-${w.week}`)).toEqual(['2026-49', '2026-50', '2026-51', '2026-52', '2027-1', '2027-2']);
  });
  it('handles a February that fits in four rows, and a leap February', () => {
    // February 2027 starts on a Monday and has 28 days.
    const feb = monthWeeks(monthIndex(2027, 1), ISO_WEEKS);
    expect(dayKey(feb[0].start)).toBe('2027-02-01');
    expect(feb.flatMap((w) => w.days).filter((d) => d.inMonth)).toHaveLength(28);
    expect(monthWeeks(monthIndex(2028, 1), ISO_WEEKS).flatMap((w) => w.days).filter((d) => d.inMonth)).toHaveLength(29);
  });
});

describe('keyboard movement', () => {
  const at = (k: string, onWeek = false): Focus => ({ day: D(k), onWeek });
  const move = (f: Focus, key: string, shift = false, ws = ISO_WEEKS, weeks = true) => {
    const n = moveFocus(f, key, shift, ws, weeks);
    return n && `${dayKey(n.day)}${n.onWeek ? ' week' : ''}`;
  };
  it('moves by day, week, month and year', () => {
    expect(move(at('2026-12-04'), 'ArrowRight')).toBe('2026-12-05');
    expect(move(at('2026-12-04'), 'ArrowLeft')).toBe('2026-12-03');
    expect(move(at('2026-12-04'), 'ArrowDown')).toBe('2026-12-11');
    expect(move(at('2026-12-04'), 'ArrowUp')).toBe('2026-11-27');
    expect(move(at('2026-12-31'), 'PageDown')).toBe('2027-01-31');
    expect(move(at('2027-01-31'), 'PageDown')).toBe('2027-02-28');
    expect(move(at('2028-02-29'), 'PageDown', true)).toBe('2029-02-28');
    expect(move(at('2026-03-31'), 'PageUp')).toBe('2026-02-28');
    expect(move(at('2026-12-04'), 'Home')).toBe('2026-11-30');
    expect(move(at('2026-12-04'), 'End')).toBe('2026-12-06');
    expect(move(at('2026-12-04'), 'Home', false, SUNDAY)).toBe('2026-11-29');
    expect(move(at('2026-12-04'), 'End', false, SATURDAY)).toBe('2026-12-04');
    expect(move(at('2026-12-04'), 'x')).toBeNull();
  });
  it('passes through the week-number cells in reading order', () => {
    expect(move(at('2026-11-30'), 'ArrowLeft')).toBe('2026-11-30 week');
    expect(move(at('2026-11-30', true), 'ArrowLeft')).toBe('2026-11-29');
    expect(move(at('2026-11-30', true), 'ArrowRight')).toBe('2026-11-30');
    expect(move(at('2026-12-06'), 'ArrowRight')).toBe('2026-12-07 week');
    expect(move(at('2026-11-30', true), 'ArrowDown')).toBe('2026-12-07 week');
    expect(move(at('2026-11-30', true), 'PageDown')).toBe('2026-12-28 week');
    // Without the column, Left and Right just step days.
    expect(move(at('2026-11-30'), 'ArrowLeft', false, ISO_WEEKS, false)).toBe('2026-11-29');
  });
  it('picks the month to show for the focus', () => {
    expect(monthForFocus(DEC_2026, at('2026-11-29'), ISO_WEEKS)).toBe(monthIndex(2026, 10));
    expect(monthForFocus(DEC_2026, at('2026-11-30', true), ISO_WEEKS)).toBe(DEC_2026);
    expect(monthForFocus(DEC_2026, at('2027-01-04', true), ISO_WEEKS)).toBe(monthIndex(2027, 0));
    expect(monthForFocus(DEC_2026, at('2026-11-23', true), ISO_WEEKS)).toBe(monthIndex(2026, 10));
  });
});

describe('focus reconciliation', () => {
  const f = (k: string, onWeek = false): Focus => ({ day: D(k), onWeek });
  const show = (r: Focus) => `${dayKey(r.day)}${r.onWeek ? ' week' : ''}`;
  const JAN_2027 = monthIndex(2027, 0);
  it('keeps a focus the grid shows', () => {
    expect(show(reconcileFocus(f('2026-12-10'), DEC_2026, ISO_WEEKS, true, D('2026-12-04')))).toBe('2026-12-10');
    expect(show(reconcileFocus(f('2026-11-30', true), DEC_2026, ISO_WEEKS, true, D('2026-12-04')))).toBe('2026-11-30 week');
  });
  it('moves to today, or the same day of the shown month, after midnight rolled the month', () => {
    expect(show(reconcileFocus(f('2026-12-10'), JAN_2027, ISO_WEEKS, true, D('2027-01-01')))).toBe('2027-01-01');
    expect(show(reconcileFocus(f('2026-12-31'), monthIndex(2027, 1), ISO_WEEKS, true, D('2027-01-01')))).toBe('2027-02-28');
  });
  it('leaves a week cell that no longer starts a row', () => {
    // Monday 2026-11-30 starts no row of Sunday weeks.
    expect(show(reconcileFocus(f('2026-11-30', true), DEC_2026, SUNDAY, true, D('2026-12-04')))).toBe('2026-12-04');
    expect(show(reconcileFocus(f('2026-11-30', true), DEC_2026, ISO_WEEKS, false, D('2026-12-04')))).toBe('2026-12-04');
  });
});

describe('dots and names', () => {
  it('sizes dots by word count', () => {
    expect([dotLevel(false, 900), dotLevel(true, undefined), dotLevel(true, 40), dotLevel(true, 250), dotLevel(true, 2000)]).toEqual([0, 1, 1, 2, 3]);
  });
  it('names months and weekdays in the locale, in grid order', () => {
    const en = localeNames('en-US', ISO_WEEKS);
    expect(en.weekdays.map((d) => d.long)).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
    expect(en.monthTitle(DEC_2026)).toBe('December 2026');
    expect(en.dayLong(D('2026-12-04'))).toBe('Friday, December 4, 2026');
    const de = localeNames('de-DE', SUNDAY);
    expect(de.weekdays[0].long).toBe('Sonntag');
    expect(de.monthName(DEC_2026)).toBe('Dezember');
    expect(localeNames('not a locale', ISO_WEEKS).months).toHaveLength(12);
  });
});

describe('midnight timer', () => {
  const tz = process.env.TZ;
  afterAll(() => {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  });
  it('waits until local midnight, also on daylight saving days', () => {
    process.env.TZ = 'Europe/Berlin';
    expect(msUntilNextDay(new Date(2026, 11, 4, 23, 59, 0))).toBe(60_250);
    // 2026-03-29 has 23 hours in Berlin.
    expect(msUntilNextDay(new Date(2026, 2, 29, 0, 30))).toBe(22.5 * 3_600_000 + 250);
    // 2026-10-25 has 25 hours.
    expect(msUntilNextDay(new Date(2026, 9, 25, 0, 30))).toBe(24.5 * 3_600_000 + 250);
  });
});
