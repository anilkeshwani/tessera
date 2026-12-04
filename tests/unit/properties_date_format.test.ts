import { afterEach, describe, expect, it, vi } from 'vitest';
import { DATE_EXAMPLE, DATE_PRESETS, DATE_TIME_PRESETS, displayDate, fullDate, isoDate, parseDisplayedDate, parseIsoDate, relativeDate, validateDatePattern } from '@/editor/properties/dateFormat';
import { inferType } from '@/editor/properties/propertyTypes';

const prefs = { dateFormat: 'D MMM YYYY', dateTimeFormat: 'D MMM YYYY HH:mm', relativeDates: false };
const zone = process.env.TZ;
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; vi.restoreAllMocks(); });

describe('property date formats', () => {
  it('formats every preset independently of the system locale', () => {
    const expected = ['2026-12-04', '4 Dec 2026', 'Dec 4, 2026', '04/12/2026', '12/04/2026'];
    DATE_PRESETS.slice(1).forEach((pattern, i) => {
      expect(fullDate(DATE_EXAMPLE, false, { ...prefs, dateFormat: pattern })).toBe(expected[i]);
      expect(validateDatePattern(pattern)).toBeNull();
      expect(isoDate(parseDisplayedDate(expected[i], false, { ...prefs, dateFormat: pattern })!)).toBe('2026-12-04');
    });
    DATE_TIME_PRESETS.slice(1).forEach((pattern, i) => {
      const value = `${expected[i]} 14:30`;
      expect(fullDate(DATE_EXAMPLE, true, { ...prefs, dateTimeFormat: pattern })).toBe(value);
      expect(validateDatePattern(pattern, true)).toBeNull();
      expect(isoDate(parseDisplayedDate(value, true, { ...prefs, dateTimeFormat: pattern })!, true)).toBe('2026-12-04T14:30');
    });
  });

  it('reads system display and ISO as well as the configured pattern', () => {
    for (const withTime of [false, true]) {
      const system = { dateFormat: '', dateTimeFormat: '', relativeDates: false };
      const label = fullDate(DATE_EXAMPLE, withTime, system);
      expect(isoDate(parseDisplayedDate(label, withTime, system)!, withTime)).toBe(isoDate(DATE_EXAMPLE, withTime));
      expect(parseDisplayedDate(isoDate(DATE_EXAMPLE, withTime), withTime, prefs)).not.toBeNull();
    }
  });

  it.each(['2026-02-29', '2026-02-30', '2026-13-01', '2026-00-12', '2026-12-00', '2026-12-04T24:00', '2026-12-04T12:60', 'December 4, 2026', '04/12/2026'])('keeps stored dates strict: %s', (input) => {
    expect(parseIsoDate(input)).toBeNull();
  });

  it('does not turn invalid stored values into valid dates', () => {
    expect(fullDate('2026-02-30', false, prefs)).toBe('2026-02-30');
    expect(parseDisplayedDate('30 Feb 2026', false, prefs)).toBeNull();
    expect(parseIsoDate('2028-02-29')).not.toBeNull();
  });

  it.each([
    ['2026-12-04T14:30:00', '2026-12-04T14:30:00.000Z'],
    ['2026-12-04 14:30:45.123456', '2026-12-04T14:30:45.123Z'],
    ['2026-12-04T14:30Z', '2026-12-04T14:30:00.000Z'],
    ['2026-12-04 14:30:45.12Z', '2026-12-04T14:30:45.120Z'],
    ['2026-12-04T14:30:45+05:30', '2026-12-04T09:00:45.000Z'],
    ['2026-12-04T14:30-0800', '2026-12-04T22:30:00.000Z'],
    [' 2026-12-04 14:30:00 ', '2026-12-04T14:30:00.000Z'],
  ])('reads inferred timestamps with their precision and offset: %s', (value, expected) => {
    process.env.TZ = 'UTC';
    expect(inferType('meeting', value)).toBe('datetime');
    expect(parseIsoDate(value)?.toISOString()).toBe(expected);
  });

  it.each(['2026-02-30T14:30:00Z', '2026-12-04T14:30:60', '2026-12-04T14:30+24:00', '2026-12-04T14:30-0160'])('rejects invalid timestamp fields: %s', (value) => {
    expect(parseIsoDate(value)).toBeNull();
  });

  it('validates local DST gaps without rejecting timestamps with explicit offsets', () => {
    process.env.TZ = 'America/New_York';
    expect(parseIsoDate('2026-03-08T02:30:00')).toBeNull();
    expect(parseIsoDate('2026-03-08T02:30:00-05:00')?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it.each(['th-TH', 'ar-EG', 'fa-IR', 'ko-KR', 'en-US', 'en-GB', 'en-US-u-hc-h11', 'en-US-u-hc-h24'])('round trips Gregorian system dates with Latin digits in %s', async (locale) => {
    const NativeFormat = Intl.DateTimeFormat;
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales, options) {
      return new NativeFormat(locales ?? locale, options);
    });
    vi.resetModules();
    const dates = await import('@/editor/properties/dateFormat');
    const system = { dateFormat: '', dateTimeFormat: '', relativeDates: false };
    for (const withTime of [false, true]) for (const hour of [0, 9, 12, 14, 23]) {
      const date = new Date(2026, 11, 4, hour, 30);
      const label = dates.fullDate(date, withTime, system);
      expect(label).toContain('2026');
      expect(label).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9\u0e50-\u0e59]/);
      const parsed = dates.parseDisplayedDate(label, withTime, system);
      expect(parsed, label).not.toBeNull();
      expect(dates.isoDate(parsed!, withTime)).toBe(dates.isoDate(date, withTime));
      expect(dates.parseDisplayedDate(label.replace('2026', '2027'), withTime, system)?.getFullYear()).toBe(2027);
    }
  });

  it.each(['', 'YYYY-MM', 'DD/MM/YY', 'YYYY-MM-DD [oops', 'YYYY-MM-DD Z', 'YYYY-MM-DD HH:mm', 'D MMMM'])('rejects incomplete or unsupported date patterns: %s', (pattern) => {
    expect(validateDatePattern(pattern)).toBeTruthy();
  });

  it('validates custom time patterns with bracketed text', () => {
    expect(validateDatePattern('D MMM YYYY [at] h:mm A', true)).toBeNull();
    expect(validateDatePattern('YYYY-MM-DD', true)).toBeTruthy();
    expect(validateDatePattern('YYYY-MM-DD h:mm', true)).toBeTruthy();
    expect(fullDate(DATE_EXAMPLE, true, { ...prefs, dateTimeFormat: 'D MMM YYYY [at] h:mm A' })).toBe('4 Dec 2026 at 2:30 PM');
  });

  it('changes relative labels at local midnight and limits them to a week', () => {
    const date = new Date(2026, 11, 4);
    expect(relativeDate(date, new Date(2026, 11, 4, 23, 59))).toBe('today');
    expect(relativeDate(date, new Date(2026, 11, 5))).toBe('yesterday');
    expect(relativeDate(new Date(2026, 11, 7), date)).toBe('in 3 days');
    expect(relativeDate(new Date(2026, 10, 27), date)).toBe('7 days ago');
    expect(relativeDate(new Date(2026, 11, 12), date)).toBeNull();
    expect(displayDate(date, false, { ...prefs, relativeDates: true }, new Date(2026, 11, 3))).toBe('tomorrow');
  });

  it.each(['Europe/Berlin', 'America/New_York'])('uses calendar days through DST in %s', (timezone) => {
    process.env.TZ = timezone;
    const spring = timezone === 'Europe/Berlin' ? 29 : 8;
    const fall = timezone === 'Europe/Berlin' ? new Date(2026, 9, 25) : new Date(2026, 10, 1);
    for (const date of [new Date(2026, 2, spring), fall]) {
      const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);
      expect(relativeDate(next, date)).toBe('tomorrow');
      expect(relativeDate(date, next)).toBe('yesterday');
      expect(isoDate(parseIsoDate(isoDate(date))!)).toBe(isoDate(date));
    }
  });
});
