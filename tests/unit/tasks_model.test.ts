import { budgetMs } from '../timingBudget';
import { describe, expect, it } from 'vitest';
import { addMonths, dayOf, formatDay, localTime, parseDay, weekday } from '@/features/panes/tasks/model/days';
import { describe as describeText, parseLine, readFields, setField, setStatus } from '@/features/panes/tasks/model/fields';
import { nextOccurrence, parseRule, ruleLabel, ruleText } from '@/features/panes/tasks/model/recurrence';
import { reminderTime, setTaskStatus, taskFromText, type CompleteOptions } from '@/features/panes/tasks/model/task';
import { parseWhen } from '@/features/panes/tasks/model/when';

const D = (s: string) => parseDay(s)!;
const F = formatDay;

// Deterministic generator for the property tests.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe('days', () => {
  it('round-trips every day from 1999 to 2101', () => {
    for (let n = dayOf(1999, 1, 1); n < dayOf(2101, 1, 1); n++) expect(parseDay(F(n))).toBe(n);
  });
  it('rejects impossible dates and knows leap years', () => {
    expect(parseDay('2026-02-29')).toBeNull();
    expect(parseDay('2028-02-29')).not.toBeNull();
    expect(parseDay('2100-02-29')).toBeNull();
    expect(parseDay('2000-02-29')).not.toBeNull();
    expect(parseDay('2026-13-01')).toBeNull();
  });
  it('clamps month arithmetic to the month length', () => {
    expect(F(addMonths(D('2026-01-31'), 1))).toBe('2026-02-28');
    expect(F(addMonths(D('2028-01-31'), 1))).toBe('2028-02-29');
    expect(F(addMonths(D('2026-12-15'), 1))).toBe('2027-01-15');
    expect(F(addMonths(D('2026-03-31'), -1))).toBe('2026-02-28');
  });
  it('names weekdays', () => {
    expect(weekday(D('2026-12-09'))).toBe(3);
    expect(weekday(D('1970-01-01'))).toBe(4);
  });
  it('builds local wall-clock times across daylight saving changes', () => {
    // Whatever the test machine's zone, the local clock reads the requested time on the requested day.
    for (const day of ['2026-03-08', '2026-03-29', '2026-10-25', '2026-11-01']) {
      const t = new Date(localTime(D(day), 9 * 60 + 30));
      expect([t.getFullYear(), t.getMonth() + 1, t.getDate(), t.getHours(), t.getMinutes()]).toEqual([+day.slice(0, 4), +day.slice(5, 7), +day.slice(8), 9, 30]);
    }
  });
});

describe('field reading', () => {
  it('reads every emoji field with exact spans', () => {
    const line = '- [ ] Pay rent ⏫ 🔁 every month on the 1st ➕ 2026-11-30 🛫 2026-12-01 ⏳ 2026-12-02 📅 2026-12-03 🆔 rent1 ⛔ a1,b2 ^blk';
    const p = parseLine(line)!;
    const got = Object.fromEntries(p.tokens.map((t) => [t.key, line.slice(t.vFrom, t.vTo)]));
    expect(got).toEqual({ priority: '⏫', recurrence: 'every month on the 1st', created: '2026-11-30', start: '2026-12-01', scheduled: '2026-12-02', due: '2026-12-03', id: 'rent1', dependsOn: 'a1,b2' });
    expect(p.tokens.find((t) => t.key === 'priority')!.value).toBe('high');
    expect(line.slice(p.bodyFrom, p.bodyTo)).toBe(line.slice(6, line.indexOf(' ^blk')));
  });
  it('reads inline fields in square and round brackets', () => {
    const t = taskFromText('a.md', 0, ' ', 'Call [due:: 2026-12-24] (priority:: high) [repeat:: every week] [completion:: 2026-12-01] [reminder:: 2026-12-24 09:30]');
    expect([F(t.due!), t.priority, t.recurrence, F(t.done!), t.reminder]).toEqual(['2026-12-24', 'high', 'every week', '2026-12-01', '2026-12-24 09:30']);
    expect(t.description).toBe('Call');
  });
  it('reads the reminder plugin form', () => {
    const t = taskFromText('a.md', 0, ' ', 'Water plants (@2026-12-10 18:00)');
    expect(t.reminder).toBe('2026-12-10 18:00');
    expect(t.description).toBe('Water plants');
  });
  it('ignores fields inside inline code and invalid values', () => {
    const t = taskFromText('a.md', 0, ' ', 'Explain `📅 2026-12-24` and [due:: soon] ✅ done');
    expect(t.due).toBeUndefined();
    expect(t.done).toBeUndefined();
  });
  it('keeps tags and link labels in the description', () => {
    const t = taskFromText('a.md', 0, ' ', 'Read [[Books/Dune|Dune]] and [site](https://x.test) #reading 📅 2026-12-24');
    expect(t.description).toBe('Read Dune and site #reading');
    expect(t.tags).toEqual(['#reading']);
  });
  it('reads emoji with a variation selector', () => {
    expect(readFields('x 📅️ 2026-12-24')[0]).toMatchObject({ key: 'due', value: '2026-12-24' });
  });
});

describe('field writing leaves every other byte alone', () => {
  const lines = [
    '- [ ] Plain task',
    '  * [/]   spaced    task   📅 2026-12-03  #tag',
    '> - [ ] quoted task [due:: 2026-12-01] ^abc-1',
    '1. [x] numbered ✅ 2026-12-01',
    '- [ ] ⏫ priority first',
    '\t- [?] tab indent (scheduled:: 2026-12-01) with text after',
    '- [ ] Pay rent ⏫ 🔁 every month on the 1st 📅 2026-12-03 ^blk',
    '- [ ] ',
  ];
  const keys = ['due', 'scheduled', 'start', 'created', 'done', 'cancelled', 'priority', 'recurrence', 'id', 'dependsOn', 'reminder'] as const;
  const sample: Record<(typeof keys)[number], string> = {
    due: '2027-01-02', scheduled: '2027-01-03', start: '2027-01-04', created: '2027-01-05', done: '2027-01-06', cancelled: '2027-01-07',
    priority: 'low', recurrence: 'every 2 weeks', id: 'abc', dependsOn: 'x,y', reminder: '2027-01-02 08:15',
  };
  for (const line of lines) {
    for (const key of keys) {
      for (const format of ['emoji', 'dataview'] as const) {
        it(`${format} ${key} on ${JSON.stringify(line)}`, () => {
          const set = setField(line, key, sample[key], { format });
          const p = parseLine(set)!;
          const tok = p.tokens.find((t) => t.key === key)!;
          expect(tok.value).toBe(sample[key]);
          const had = parseLine(line)!.tokens.some((t) => t.key === key);
          // Removing what was added restores the original exactly.
          if (!had) expect(setField(set, key, null)).toBe(line.replace(/[ \t]+$/, line.endsWith('] ') ? ' ' : ''));
          // Text outside the field is unchanged.
          expect(set.slice(0, tok.from).replace(/[ \t]+$/, '')).toBe(line.slice(0, Math.min(line.length, tok.from)).replace(/[ \t]+$/, '').slice(0, set.slice(0, tok.from).replace(/[ \t]+$/, '').length));
          const id = /\s\^[\w-]+$/.exec(line);
          if (id) expect(set.endsWith(id[0])).toBe(true);
        });
      }
    }
  }
  it('edits an existing value in place, in its own convention', () => {
    expect(setField('- [ ] a  📅  2026-12-01  b', 'due', '2027-01-01', { format: 'dataview' })).toBe('- [ ] a  📅  2027-01-01  b');
    expect(setField('- [ ] a (due::2026-12-01) b', 'due', '2027-01-01')).toBe('- [ ] a (due::2027-01-01) b');
    expect(setField('- [ ] a ⏫ b', 'priority', 'lowest')).toBe('- [ ] a ⏬ b');
    expect(setField('- [ ] a ⏫ b', 'priority', 'none')).toBe('- [ ] a b');
  });
  it('puts a new emoji reminder before the standard fields', () => {
    expect(setField('- [ ] call 📅 2026-12-24', 'reminder', '09:30')).toBe('- [ ] call ⏰ 09:30 📅 2026-12-24');
  });
  it('removes a field at the start of the body without gluing text to the box', () => {
    expect(setField('- [ ] ⏫ first', 'priority', null)).toBe('- [ ] first');
  });
  it('sets the status character only', () => {
    expect(setStatus('  - [ ] a [x] b', '/')).toBe('  - [/] a [x] b');
  });
  it('property: random edits never touch text outside the field', () => {
    const r = rng(7);
    const words = ['call', 'Mia', '#home', '[[Plan]]', 'buy', 'milk', '`code`', '(paren)', 'ok'];
    for (let i = 0; i < 400; i++) {
      const desc = Array.from({ length: 1 + Math.floor(r() * 5) }, () => words[Math.floor(r() * words.length)]).join(' ');
      const line = `${'  '.repeat(Math.floor(r() * 3))}- [ ] ${desc}`;
      const key = keys[Math.floor(r() * keys.length)];
      const once = setField(line, key, sample[key], { format: r() < 0.5 ? 'emoji' : 'dataview' });
      expect(once.startsWith(line.slice(0, 6))).toBe(true);
      expect(describeText(once.slice(6), readFields(once.slice(6)))).toBe(describeText(line.slice(6), readFields(line.slice(6))));
      expect(setField(once, key, null)).toBe(line);
    }
  });
});

describe('recurrence rules', () => {
  const cases: [string, string, string[]][] = [
    ['every day', '2026-12-30', ['2026-12-31', '2027-01-01', '2027-01-02']],
    ['every 3 days', '2026-02-27', ['2026-03-02', '2026-03-05']],
    ['every week', '2026-12-09', ['2026-12-16', '2026-12-23']],
    ['every 2 weeks', '2026-12-09', ['2026-12-23', '2027-01-06']],
    ['every weekday', '2026-12-11', ['2026-12-14', '2026-12-15']],
    ['every weekend', '2026-12-11', ['2026-12-12', '2026-12-13', '2026-12-19']],
    ['every monday', '2026-12-09', ['2026-12-14', '2026-12-21']],
    ['every tuesday, friday', '2026-12-09', ['2026-12-11', '2026-12-15', '2026-12-18']],
    ['every week on Monday and Thursday', '2026-12-07', ['2026-12-10', '2026-12-14']],
    ['every 2 weeks on Monday, Friday', '2026-12-07', ['2026-12-11', '2026-12-21', '2026-12-25', '2027-01-04']],
    ['every month', '2026-01-31', ['2026-02-28', '2026-03-28']],
    ['every month on the 31st', '2026-01-31', ['2026-02-28', '2026-03-31', '2026-04-30']],
    ['every month on the last day', '2028-01-31', ['2028-02-29', '2028-03-31']],
    ['every month on the last', '2026-11-30', ['2026-12-31', '2027-01-31']],
    ['every month on the 15th', '2026-12-10', ['2026-12-15', '2027-01-15']],
    ['every 3 months on the 1st', '2026-12-01', ['2027-03-01', '2027-06-01']],
    ['every month on the 2nd Tuesday', '2026-12-01', ['2026-12-08', '2027-01-12']],
    ['every month on the last Friday', '2026-12-01', ['2026-12-25', '2027-01-29']],
    ['every month on the 5th Monday', '2026-12-01', ['2027-03-29', '2027-05-31']],
    ['every year', '2028-02-29', ['2029-02-28', '2030-02-28']],
    ['every year on December 24', '2026-12-25', ['2027-12-24']],
    ['every year on the 29th of February', '2026-03-01', ['2027-02-28', '2028-02-29']],
    ['every December 24', '2026-01-01', ['2026-12-24', '2027-12-24']],
    ['every 2 years', '2026-06-15', ['2028-06-15']],
    ['every week until 2026-12-23', '2026-12-09', ['2026-12-16', '2026-12-23']],
    ['daily', '2026-12-31', ['2027-01-01']],
    ['every other week', '2026-12-09', ['2026-12-23']],
  ];
  for (const [text, from, want] of cases) {
    it(`${text} from ${from}`, () => {
      const rule = parseRule(text);
      expect(rule, text).not.toBeNull();
      const got: string[] = [];
      let d: number | null = D(from);
      for (let i = 0; i < want.length; i++) {
        d = nextOccurrence(rule!, d!);
        if (d === null) break;
        got.push(F(d));
      }
      expect(got).toEqual(want);
    });
  }
  it('ends with until', () => {
    const r = parseRule('every week until 2026-12-23')!;
    expect(nextOccurrence(r, D('2026-12-23'))).toBeNull();
  });
  it('rejects what it does not understand', () => {
    for (const t of ['every', 'every blue moon', 'sometimes', 'every month on the 40th', 'every week when', 'every day until soon']) expect(parseRule(t), t).toBeNull();
  });
  it('reads when done', () => {
    expect(parseRule('every 2 days when done')).toMatchObject({ unit: 'day', interval: 2, whenDone: true });
  });
  it('canonical text parses back to the same rule', () => {
    for (const [text] of cases) {
      const r = parseRule(text)!;
      expect(parseRule(ruleText(r)), ruleText(r)).toEqual(r);
      expect(ruleLabel(r).length).toBeGreaterThan(2);
    }
  });
  it('property: next occurrences are strictly increasing and match the rule', () => {
    const r = rng(42);
    const rules = cases.map(([t]) => parseRule(t)!).filter((x) => x.until === undefined);
    for (let i = 0; i < 300; i++) {
      const rule = rules[Math.floor(r() * rules.length)];
      let d: number | null = dayOf(2024 + Math.floor(r() * 6), 1 + Math.floor(r() * 12), 1 + Math.floor(r() * 28));
      for (let k = 0; k < 20 && d !== null; k++) {
        const n = nextOccurrence(rule, d);
        expect(n).not.toBeNull();
        expect(n!).toBeGreaterThan(d);
        if (rule.weekdays) expect(rule.weekdays).toContain(weekday(n!));
        if (rule.unit === 'day' && !rule.weekdays) expect(n! - d).toBe(rule.interval);
        if (rule.unit === 'week' && !rule.weekdays) expect(n! - d).toBe(7 * rule.interval);
        d = n;
      }
    }
  });
});

describe('completing tasks', () => {
  const opts: CompleteOptions = { today: D('2026-12-09'), format: 'emoji', stamp: true, placement: 'above', skipPast: false };
  it('stamps the done date and removes it again on reopen', () => {
    const done = setTaskStatus('- [ ] call', 'x', opts);
    expect(done.lines).toEqual(['- [x] call ✅ 2026-12-09']);
    expect(setTaskStatus(done.lines[0], ' ', opts).lines).toEqual(['- [ ] call']);
  });
  it('writes the next occurrence above with every date moved by the same amount', () => {
    const r = setTaskStatus('  - [ ] Pay rent 🔁 every month on the 1st ⏳ 2026-11-28 📅 2026-12-01 ^rent', 'x', opts);
    expect(r.lines).toEqual([
      '  - [ ] Pay rent 🔁 every month on the 1st ⏳ 2026-12-29 📅 2027-01-01',
      '  - [x] Pay rent 🔁 every month on the 1st ⏳ 2026-11-28 📅 2026-12-01 ^rent ✅ 2026-12-09'.replace(' ^rent ✅ 2026-12-09', ' ✅ 2026-12-09 ^rent'),
    ]);
    expect(r.self).toBe(1);
  });
  it('places the next occurrence below when asked and keeps the dataview form', () => {
    const r = setTaskStatus('- [/] Water [repeat:: every 2 days when done] [due:: 2026-12-01]', 'x', { ...opts, placement: 'below', format: 'dataview' });
    expect(r.lines).toEqual(['- [x] Water [repeat:: every 2 days when done] [due:: 2026-12-01] [completion:: 2026-12-09]', '- [ ] Water [repeat:: every 2 days when done] [due:: 2026-12-11]']);
  });
  it('can skip occurrences that are already past', () => {
    const r = setTaskStatus('- [ ] Standup 🔁 every weekday 📅 2026-12-01', 'x', { ...opts, skipPast: true });
    expect(r.lines[0]).toBe('- [ ] Standup 🔁 every weekday 📅 2026-12-10');
  });
  it('moves a dated reminder with the task and keeps a time-only one', () => {
    expect(setTaskStatus('- [ ] A ⏰ 2026-12-01 08:00 🔁 every week 📅 2026-12-01', 'x', opts).lines[0]).toBe('- [ ] A ⏰ 2026-12-08 08:00 🔁 every week 📅 2026-12-08');
    expect(setTaskStatus('- [ ] A ⏰ 08:00 🔁 every week 📅 2026-12-01', 'x', opts).lines[0]).toBe('- [ ] A ⏰ 08:00 🔁 every week 📅 2026-12-08');
  });
  it('writes no next occurrence past the end date and reports a rule it cannot read', () => {
    expect(setTaskStatus('- [ ] A 🔁 every week until 2026-12-05 📅 2026-12-01', 'x', opts).lines).toHaveLength(1);
    expect(setTaskStatus('- [ ] A 🔁 every blue moon 📅 2026-12-01', 'x', opts)).toMatchObject({ badRule: 'every blue moon' });
  });
  it('cancels with a cancelled date and no next occurrence', () => {
    expect(setTaskStatus('- [ ] A 🔁 every week 📅 2026-12-01', '-', opts).lines).toEqual(['- [-] A 🔁 every week 📅 2026-12-01 ❌ 2026-12-09']);
  });
  it('gives a dateless repeating task a due date', () => {
    expect(setTaskStatus('- [ ] Stretch 🔁 every day', 'x', opts).lines[0]).toBe('- [ ] Stretch 🔁 every day 📅 2026-12-10');
  });
  it('resets the created date to today', () => {
    expect(setTaskStatus('- [ ] A 🔁 every day ➕ 2026-01-01 📅 2026-12-09', 'x', opts).lines[0]).toBe('- [ ] A 🔁 every day ➕ 2026-12-09 📅 2026-12-10');
  });
});

describe('reminders', () => {
  const o = { defaultTime: 9 * 60, allDue: false };
  it('uses the time on the due day, a full date and time, or the default time', () => {
    const t = taskFromText('a', 0, ' ', 'x ⏰ 14:30 📅 2026-12-24');
    expect(new Date(reminderTime(t, o)!).getHours()).toBe(14);
    expect(new Date(reminderTime(taskFromText('a', 0, ' ', 'x ⏰ 2026-12-24'), o)!).getHours()).toBe(9);
    expect(reminderTime(taskFromText('a', 0, ' ', 'x 📅 2026-12-24'), o)).toBeNull();
    expect(new Date(reminderTime(taskFromText('a', 0, ' ', 'x 📅 2026-12-24'), { ...o, allDue: true })!).getDate()).toBe(24);
    expect(reminderTime(taskFromText('a', 0, 'x', 'x ⏰ 2026-12-24 10:00'), o)).toBeNull();
  });
});

describe('date phrases', () => {
  const today = D('2026-12-09'); // a Wednesday
  const cases: [string, string, string?][] = [
    ['today', '2026-12-09'], ['tomorrow', '2026-12-10'], ['tmr 9am', '2026-12-10', '09:00'],
    ['fri', '2026-12-11'], ['wednesday', '2026-12-16'], ['this wed', '2026-12-09'], ['next fri', '2026-12-18'], ['next monday', '2026-12-14'],
    ['in 3 days', '2026-12-12'], ['2w', '2026-12-23'], ['in 1 month', '2027-01-09'], ['next week', '2026-12-14'], ['next month', '2027-01-01'],
    ['dec 24', '2026-12-24'], ['24 dec', '2026-12-24'], ['december 24th 2027', '2027-12-24'], ['jan 5', '2027-01-05'],
    ['2026-12-31', '2026-12-31'], ['fri at 14:30', '2026-12-11', '14:30'], ['tomorrow 5pm', '2026-12-10', '17:00'],
    ['tonight', '2026-12-09', '20:00'], ['at 9', '2026-12-09', '09:00'], ['weekend', '2026-12-12'], ['end of month', '2026-12-31'],
    ['feb 29', '2028-02-29'],
  ];
  for (const [phrase, day, time] of cases) {
    it(phrase, () => {
      const w = parseWhen(phrase, today);
      expect(w, phrase).not.toBeNull();
      expect(F(w!.day)).toBe(day);
      expect(w!.time === undefined ? undefined : `${String(Math.floor(w!.time / 60)).padStart(2, '0')}:${String(w!.time % 60).padStart(2, '0')}`).toBe(time);
    });
  }
  it('rejects partial and unknown words', () => {
    for (const p of ['tomo', 'f', 'dec 32', 'soon', 'every week', '9']) expect(parseWhen(p, today), p).toBeNull();
  });
});

describe('rules from note text cannot stall the app', () => {
  const quick = (fn: () => unknown) => {
    const t = performance.now();
    fn();
    expect(performance.now() - t).toBeLessThan(budgetMs(20));
  };
  it('refuses huge intervals', () => {
    for (const t of ['every 999999999999 weeks on Monday', 'every 1001 days', 'every 99999 months on the 1st', 'every 5000 years']) expect(parseRule(t), t).toBeNull();
    expect(parseRule('every 1000 weeks on Monday')).not.toBeNull();
  });
  it('answers within milliseconds for the largest intervals and the last years', () => {
    const texts = ['every 1000 weeks on Monday, Friday', 'every 1000 days', 'every 1000 months on the 5th Monday', 'every 1000 months on the last day', 'every 1000 years on the 29th of February', 'every weekday', 'every month on the 31st'];
    for (const text of texts) {
      const rule = parseRule(text)!;
      for (const from of ['1970-01-01', '2026-12-09', '9999-12-31', '9990-02-28']) quick(() => nextOccurrence(rule, D(from)));
    }
    expect(nextOccurrence(parseRule('every day')!, D('9999-12-31'))).toBeNull();
  });
  it('catches up a long-overdue repeating task in bounded time', () => {
    const opts: CompleteOptions = { today: D('2026-12-09'), format: 'emoji', stamp: false, placement: 'above', skipPast: true };
    for (const rule of ['every day', 'every weekday', 'every month on the 2nd Tuesday', 'every 1000 weeks on Monday']) {
      quick(() => {
        const r = setTaskStatus(`- [ ] A 🔁 ${rule} 📅 1970-01-01`, 'x', opts);
        const due = parseLine(r.lines[0])!.tokens.find((t) => t.key === 'due')!.value;
        expect(D(due)).toBeGreaterThan(opts.today);
      });
    }
  });
});

describe('long lines', () => {
  it('reads fields of a 1 MB task line quickly', () => {
    const text = 'a '.repeat(1000) + '📅 2026-12-24 ' + '[x:: '.repeat(100_000) + ' '.repeat(400_000);
    const t = performance.now();
    expect(taskFromText('a', 0, ' ', text).due).toBe(D('2026-12-24'));
    expect(performance.now() - t).toBeLessThan(budgetMs(50));
  });
});
