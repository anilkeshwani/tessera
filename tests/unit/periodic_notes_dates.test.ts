import { afterAll, describe, expect, it } from 'vitest';
import { dayjs } from '@/features/workflow/shared/dates';
import {
  addMonthsClamped, addPeriods, dateFromDay, dayFromDate, dayKey, dayOf, daysInMonth, firstWeekStart, ISO_WEEKS, isLeapYear, parseDayKey,
  periodEnd, periodStart, startOfWeek, weekday, weekNumber, weeksInWeekYear, weekStartFromNumber, weekSystemFor, type PeriodKind, type WeekSystem,
} from '@/features/workflow/periodic/periodDates';
import { checkFormat, compileFormat, formatDay, ordinal, parseDay, parsePeriodName } from '@/features/workflow/periodic/periodFormat';

const D = (key: string) => parseDayKey(key)!;
const SUNDAY: WeekSystem = { firstDay: 0, minDays: 1 };
const SATURDAY: WeekSystem = { firstDay: 6, minDays: 1 };

describe('day numbers', () => {
  it('round trip keys and know weekdays', () => {
    expect(dayKey(0)).toBe('1970-01-01');
    expect(weekday(0)).toBe(4);
    expect(weekday(D('2026-12-04'))).toBe(5);
    expect(parseDayKey('2026-02-30')).toBeNull();
    for (let d = D('1999-12-01'); d < D('2001-03-01'); d++) expect(parseDayKey(dayKey(d))).toBe(d);
  });

  it('handle leap years', () => {
    expect([1900, 2000, 2024, 2025, 2028, 2100].map(isLeapYear)).toEqual([false, true, true, false, true, false]);
    expect(daysInMonth(2028, 1)).toBe(29);
    expect(daysInMonth(2026, 1)).toBe(28);
    expect(dayKey(addMonthsClamped(D('2028-01-31'), 1))).toBe('2028-02-29');
    expect(dayKey(addMonthsClamped(D('2028-02-29'), 12))).toBe('2029-02-28');
    expect(dayKey(addMonthsClamped(D('2026-03-31'), -1))).toBe('2026-02-28');
  });

  describe('local dates across daylight saving changes', () => {
    const tz = process.env.TZ;
    afterAll(() => {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    });
    for (const zone of ['Europe/Berlin', 'America/New_York', 'America/Sao_Paulo', 'Australia/Lord_Howe', 'Pacific/Apia']) {
      it(`map every day to itself in ${zone}`, () => {
        process.env.TZ = zone;
        for (let d = D('2011-01-01'); d <= D('2019-12-31'); d++) {
          // Samoa skipped 2011-12-30 by moving across the date line; no local moment has that date.
          if (zone === 'Pacific/Apia' && dayKey(d) === '2011-12-30') continue;
          const date = dateFromDay(d);
          expect(dayFromDate(date)).toBe(d);
          // A late-evening moment still belongs to its day on the 23- and 25-hour days.
          expect(dayFromDate(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 30))).toBe(d);
        }
      });
    }
    it('skip no day where midnight does not exist (Sao Paulo, 2018-11-04)', () => {
      process.env.TZ = 'America/Sao_Paulo';
      const d = D('2018-11-04');
      expect(dateFromDay(d).getHours()).toBe(1);
      expect(dayFromDate(dateFromDay(d))).toBe(d);
    });
    it('count the day Samoa skipped (2011-12-30) as a calendar day', () => {
      process.env.TZ = 'Pacific/Apia';
      expect(dayKey(D('2011-12-29') + 1)).toBe('2011-12-30');
    });
  });
});

describe('ISO 8601 weeks', () => {
  const cases: [string, number, number][] = [
    ['2026-12-03', 2026, 49],
    ['2021-01-01', 2020, 53],
    ['2021-01-03', 2020, 53],
    ['2021-01-04', 2021, 1],
    ['2024-12-30', 2025, 1],
    ['2025-12-29', 2026, 1],
    ['2026-12-31', 2026, 53],
    ['2027-01-03', 2026, 53],
    ['2027-01-04', 2027, 1],
    ['2008-12-29', 2009, 1],
    ['2010-01-03', 2009, 53],
    ['2028-02-29', 2028, 9],
  ];
  for (const [key, weekYear, week] of cases) {
    it(`${key} is ${weekYear}-W${week}`, () => expect(weekNumber(D(key), ISO_WEEKS)).toEqual({ weekYear, week }));
  }

  it('agree with dayjs isoWeek for every day from 1995 to 2045', () => {
    for (let d = D('1995-01-01'); d <= D('2045-12-31'); d++) {
      const j = dayjs(dateFromDay(d));
      const w = weekNumber(d, ISO_WEEKS);
      if (w.week !== j.isoWeek() || w.weekYear !== j.isoWeekYear()) throw new Error(`${dayKey(d)}: ${JSON.stringify(w)} vs ${j.isoWeekYear()}-${j.isoWeek()}`);
    }
  });

  it('count 52 or 53 weeks and invert week numbers', () => {
    expect(weeksInWeekYear(2020, ISO_WEEKS)).toBe(53);
    expect(weeksInWeekYear(2026, ISO_WEEKS)).toBe(53);
    expect(weeksInWeekYear(2027, ISO_WEEKS)).toBe(52);
    expect(dayKey(firstWeekStart(2026, ISO_WEEKS))).toBe('2025-12-29');
    expect(weekStartFromNumber(2027, 53, ISO_WEEKS)).toBeNull();
    expect(weekStartFromNumber(2027, 0, ISO_WEEKS)).toBeNull();
    for (let y = 2000; y <= 2040; y++) {
      for (let w = 1; w <= weeksInWeekYear(y, ISO_WEEKS); w++) expect(weekNumber(weekStartFromNumber(y, w, ISO_WEEKS)!, ISO_WEEKS)).toEqual({ weekYear: y, week: w });
    }
  });
});

describe('weeks that start on Sunday or Saturday', () => {
  it('match dayjs (English: Sunday, week 1 holds January 1) for every day from 1995 to 2045', () => {
    for (let d = D('1995-01-01'); d <= D('2045-12-31'); d++) {
      const j = dayjs(dateFromDay(d));
      const w = weekNumber(d, SUNDAY);
      if (w.week !== j.week() || w.weekYear !== j.weekYear()) throw new Error(`${dayKey(d)}: ${JSON.stringify(w)} vs ${j.weekYear()}-${j.week()}`);
    }
  });

  it('number weeks around new year by the week that holds January 1', () => {
    // 2026-12-27 is a Sunday; that week holds 2027-01-01.
    expect(weekNumber(D('2026-12-27'), SUNDAY)).toEqual({ weekYear: 2027, week: 1 });
    expect(weekNumber(D('2026-12-26'), SUNDAY)).toEqual({ weekYear: 2026, week: 52 });
    // 2026-12-26 is a Saturday, the first day of the Saturday week holding January 1.
    expect(weekNumber(D('2026-12-26'), SATURDAY)).toEqual({ weekYear: 2027, week: 1 });
    expect(weekNumber(D('2026-12-25'), SATURDAY)).toEqual({ weekYear: 2026, week: 52 });
    expect(dayKey(startOfWeek(D('2026-12-04'), SATURDAY))).toBe('2026-11-28');
  });

  it('round trip week numbers for every week system', () => {
    for (const ws of [ISO_WEEKS, SUNDAY, SATURDAY, { firstDay: 0, minDays: 4 }, { firstDay: 1, minDays: 1 }, { firstDay: 5, minDays: 7 }]) {
      for (let d = D('2015-12-01'); d <= D('2032-01-31'); d += 3) {
        const { weekYear, week } = weekNumber(d, ws);
        expect(weekStartFromNumber(weekYear, week, ws)).toBe(startOfWeek(d, ws));
      }
    }
  });

  it('pick the week system from the setting and the locale', () => {
    expect(weekSystemFor('monday')).toEqual(ISO_WEEKS);
    expect(weekSystemFor('sunday')).toEqual(SUNDAY);
    expect(weekSystemFor('saturday')).toEqual(SATURDAY);
    expect(weekSystemFor('nonsense')).toEqual(ISO_WEEKS);
    expect(weekSystemFor('locale', 'de-DE')).toEqual(ISO_WEEKS);
    const us = weekSystemFor('locale', 'en-US');
    // Runtimes without CLDR week data fall back to ISO weeks.
    expect([JSON.stringify(SUNDAY), JSON.stringify(ISO_WEEKS)]).toContain(JSON.stringify(us));
  });
});

describe('periods', () => {
  const at = (kind: PeriodKind, key: string, ws = ISO_WEEKS) => dayKey(periodStart(kind, D(key), ws));
  it('start where they should', () => {
    expect(at('day', '2026-12-04')).toBe('2026-12-04');
    expect(at('week', '2026-12-04')).toBe('2026-11-30');
    expect(at('week', '2026-12-04', SUNDAY)).toBe('2026-11-29');
    expect(at('month', '2026-12-04')).toBe('2026-12-01');
    expect(at('quarter', '2026-11-15')).toBe('2026-10-01');
    expect(at('quarter', '2026-03-31')).toBe('2026-01-01');
    expect(at('quarter', '2026-04-01')).toBe('2026-04-01');
    expect(at('year', '2026-12-04')).toBe('2026-01-01');
  });
  it('step and end', () => {
    expect(dayKey(addPeriods('quarter', D('2026-10-01'), 1, ISO_WEEKS))).toBe('2027-01-01');
    expect(dayKey(addPeriods('quarter', D('2026-01-01'), -1, ISO_WEEKS))).toBe('2025-10-01');
    expect(dayKey(addPeriods('month', D('2026-12-01'), 1, ISO_WEEKS))).toBe('2027-01-01');
    expect(dayKey(addPeriods('week', D('2026-12-28'), 1, ISO_WEEKS))).toBe('2027-01-04');
    expect(dayKey(periodEnd('month', D('2028-02-01'), ISO_WEEKS))).toBe('2028-02-29');
    expect(dayKey(periodEnd('quarter', D('2026-10-01'), ISO_WEEKS))).toBe('2026-12-31');
    expect(dayKey(periodEnd('week', D('2026-11-29'), SUNDAY))).toBe('2026-12-05');
    expect(dayKey(periodEnd('year', D('2026-01-01'), ISO_WEEKS))).toBe('2026-12-31');
  });
});

describe('format and parse', () => {
  const day = D('2026-12-04');
  it('formats every token', () => {
    expect(formatDay(day, 'YYYY YY Q MMMM MMM MM M Do DD D dddd ddd dd d', ISO_WEEKS)).toBe('2026 26 4 December Dec 12 12 4th 04 4 Friday Fri Fr 5');
    expect(formatDay(day, 'GGGG-[W]WW W gggg ww w wo', ISO_WEEKS)).toBe('2026-W49 49 2026 49 49 49th');
    expect(formatDay(D('2027-01-01'), 'GGGG-[W]WW|gggg-[W]ww', SUNDAY)).toBe('2026-W53|2027-W01');
    expect(formatDay(day, '[YYYY] YYYY/MM/[Daily] DD', ISO_WEEKS)).toBe('YYYY 2026/12/Daily 04');
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th']);
  });

  it('formats like dayjs for the tokens daily notes have always used', () => {
    const formats = ['YYYY-MM-DD', 'YYYY/MM/YYYY-MM-DD', 'YYYY-MM-DD dddd', 'DD.MM.YYYY', 'MMMM D, YYYY', 'ddd MMM Do YY', 'YYYY-[W]WW', 'GGGG [Q]Q M d dd'];
    for (let d = D('2026-12-20'); d <= D('2027-01-10'); d++) {
      for (const f of formats) expect(formatDay(d, f, ISO_WEEKS), f).toBe(dayjs(dateFromDay(d)).format(f));
    }
  });

  it('round trips days through many formats over leap years and year ends', () => {
    const formats = ['YYYY-MM-DD', 'YYYYMMDD', 'YYYY/MM/YYYY-MM-DD', 'YYYY-MM-DD dddd', 'D.M.YYYY', 'MMMM Do, YYYY', 'YY-MM-DD', 'GGGG-[W]WW-d', 'gggg-[W]ww-ddd'];
    for (const ws of [ISO_WEEKS, SUNDAY, SATURDAY]) {
      for (let d = D('2027-12-20'); d <= D('2029-01-10'); d++) {
        for (const f of formats) expect(parseDay(formatDay(d, f, ws), f, ws), `${f} ${dayKey(d)}`).toBe(d);
      }
    }
  });

  it('parses strictly', () => {
    expect(parseDay('2026-02-29', 'YYYY-MM-DD', ISO_WEEKS)).toBeNull();
    expect(parseDay('2028-02-29', 'YYYY-MM-DD', ISO_WEEKS)).toBe(D('2028-02-29'));
    expect(parseDay('2026-12-4', 'YYYY-MM-DD', ISO_WEEKS)).toBeNull();
    expect(parseDay('2026-12-04 Monday', 'YYYY-MM-DD dddd', ISO_WEEKS)).toBeNull();
    expect(parseDay('2026-12-04 Friday', 'YYYY-MM-DD dddd', ISO_WEEKS)).toBe(day);
    expect(parseDay('2026-W54', 'GGGG-[W]WW', ISO_WEEKS)).toBeNull();
    expect(parseDay('2026-W53', 'GGGG-[W]WW', ISO_WEEKS)).toBe(D('2026-12-28'));
    expect(parseDay('2027-W53', 'GGGG-[W]WW', ISO_WEEKS)).toBeNull();
    expect(parseDay('notes', 'YYYY', ISO_WEEKS)).toBeNull();
    expect(parseDay('2026-12-04 10', 'YYYY-MM-DD HH', ISO_WEEKS)).toBeNull();
  });

  it('reads period names only at the period start', () => {
    expect(parsePeriodName('week', '2026-W01', 'gggg-[W]ww', ISO_WEEKS)).toBe(D('2025-12-29'));
    expect(parsePeriodName('week', '2027-W01', 'gggg-[W]ww', SUNDAY)).toBe(D('2026-12-27'));
    expect(parsePeriodName('month', '2026-12', 'YYYY-MM', ISO_WEEKS)).toBe(D('2026-12-01'));
    expect(parsePeriodName('quarter', '2026-Q4', 'YYYY-[Q]Q', ISO_WEEKS)).toBe(D('2026-10-01'));
    expect(parsePeriodName('year', '2026', 'YYYY', ISO_WEEKS)).toBe(D('2026-01-01'));
    expect(parsePeriodName('week', 'Week of 2026-11-30', '[Week of] YYYY-MM-DD', ISO_WEEKS)).toBe(D('2026-11-30'));
    expect(parsePeriodName('week', 'Week of 2026-12-01', '[Week of] YYYY-MM-DD', ISO_WEEKS)).toBeNull();
    expect(parsePeriodName('month', '2026-12-05', 'YYYY-MM-DD', ISO_WEEKS)).toBeNull();
  });

  it('notes the tokens it cannot read and unclosed escapes', () => {
    expect(compileFormat('YYYY-MM-DD HH:mm').unsupported).toEqual(['HH', 'mm']);
    expect(compileFormat('[Week YYYY').unbalanced).toBe(true);
  });
});

describe('format checks', () => {
  const ok = (kind: PeriodKind, f: string, ws = ISO_WEEKS) => checkFormat(kind, f, ws).level;
  it('accept the defaults and common formats', () => {
    for (const [k, f] of [['day', 'YYYY-MM-DD'], ['day', 'YYYY/MM/YYYY-MM-DD dddd'], ['week', 'gggg-[W]ww'], ['week', 'GGGG-[W]WW'], ['month', 'YYYY-MM'], ['month', 'YYYY/MMMM'], ['quarter', 'YYYY-[Q]Q'], ['year', 'YYYY'], ['week', '[Week of] YYYY-MM-DD']] as const) {
      expect(ok(k, f), `${k} ${f}`).toBe('ok');
    }
    expect(ok('week', 'gggg-[W]ww', SUNDAY)).toBe('ok');
  });
  it('reject formats whose notes could not be found again', () => {
    const week = checkFormat('week', 'YYYY-[W]ww', ISO_WEEKS);
    expect(week.level).toBe('error');
    expect(week.message).toMatch(/gggg/);
    expect(checkFormat('week', 'YYYY-[W]WW', ISO_WEEKS).message).toMatch(/GGGG/);
    expect(checkFormat('week', 'YYYY-MM', ISO_WEEKS).message).toMatch(/needs a week/);
    expect(checkFormat('day', 'YYYY-MM', ISO_WEEKS).level).toBe('error');
    expect(checkFormat('month', 'MM', ISO_WEEKS).message).toMatch(/needs a month/);
    expect(checkFormat('month', 'YYYY-MM-[01]', ISO_WEEKS).level).toBe('ok');
    expect(checkFormat('day', '[Day] D', ISO_WEEKS).message).toMatch(/needs a day/);
    expect(checkFormat('day', '[Daily]', ISO_WEEKS).message).toMatch(/no date tokens/);
    expect(checkFormat('day', 'YYYY:MM:DD', ISO_WEEKS).message).toMatch(/cannot hold/);
    expect(checkFormat('day', 'YYYY//MM-DD', ISO_WEEKS).message).toMatch(/empty or dot folder/);
    expect(checkFormat('day', 'YYYY-MM-DD HH', ISO_WEEKS).message).toMatch(/HH is not a date token/);
    expect(checkFormat('day', '[YYYY-MM-DD', ISO_WEEKS).message).toMatch(/no closing/);
    expect(checkFormat('week', 'GGGG-[W]ww', ISO_WEEKS).level).toBe('error');
  });
  it('warn when ISO week tokens meet another week start', () => {
    const c = checkFormat('week', 'GGGG-[W]WW', SUNDAY);
    expect(c.level).toBe('error');
    expect(checkFormat('day', 'GGGG-[W]WW-E', SUNDAY).level).toBe('error');
    expect(checkFormat('week', 'gggg-[W]ww', SATURDAY).level).toBe('ok');
  });
});
