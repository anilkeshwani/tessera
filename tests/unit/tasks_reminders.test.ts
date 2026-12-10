import { budgetMs } from '../timingBudget';
import { describe, expect, it } from 'vitest';
import {
  FRESH_MS,
  MAX_WAIT_MS,
  check,
  emptyRecord,
  parseRecord,
  reminderKey,
  type ReminderEntry,
  type ReminderRecord,
} from '@/features/panes/tasks/reminders/schedule';

const NOW = Date.UTC(2026, 0, 10, 12, 0, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

function entry(at: number, text = 'task', path = 'a.md', line = 0): ReminderEntry {
  return { key: reminderKey(path, text, at), at, path, line, text };
}

function rec(lastCheck: number | null, extra: Partial<ReminderRecord> = {}): ReminderRecord {
  return { ...emptyRecord(), lastCheck, ...extra };
}

describe('check: first run', () => {
  it('fires and files nothing, and only records lastCheck', () => {
    const r = check([entry(NOW - MIN), entry(NOW - 5 * HOUR)], emptyRecord(), NOW);
    expect(r.fire).toEqual([]);
    expect(r.missed).toEqual([]);
    expect(r.record.lastCheck).toBe(NOW);
    expect(r.record.fired).toEqual([]);
    expect(r.record.missed).toEqual([]);
  });
});

describe('check: window', () => {
  const last = NOW - 5 * MIN;
  const cases: { name: string; at: number; fire: boolean; missed: boolean }[] = [
    { name: 'inside the window and fresh', at: NOW - MIN, fire: true, missed: false },
    { name: 'exactly now', at: NOW, fire: true, missed: false },
    // The window reaches back FRESH_MS so a reminder indexed late still fires once.
    { name: 'exactly lastCheck but fresh and not yet fired', at: last, fire: true, missed: false },
    { name: 'before lastCheck, fresh and not yet fired', at: last - MIN, fire: true, missed: false },
    { name: 'before lastCheck and older than FRESH_MS', at: NOW - FRESH_MS - MIN, fire: false, missed: false },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const e = entry(c.at);
      const r = check([e], rec(last), NOW);
      expect(r.fire).toEqual(c.fire ? [e] : []);
      expect(r.missed).toEqual(c.missed ? [e] : []);
    });
  }

  it('fires a reminder exactly FRESH_MS late and files one a millisecond later as missed', () => {
    const last2 = NOW - HOUR;
    const edge = entry(NOW - FRESH_MS, 'edge');
    const late = entry(NOW - FRESH_MS - 1, 'late');
    const r = check([edge, late], rec(last2), NOW);
    expect(r.fire).toEqual([edge]);
    expect(r.missed).toEqual([late]);
    expect(r.record.missed).toEqual([late]);
    expect(r.record.fired).toEqual([edge.key, late.key]);
  });

  it('does nothing for a future reminder and waits for the gap, clamped', () => {
    const last2 = NOW - MIN;
    const gaps: [number, number][] = [
      [10_000, 10_000],
      [100, 250],
      [HOUR, MAX_WAIT_MS],
      [MAX_WAIT_MS, MAX_WAIT_MS],
      [1, 250],
    ];
    for (const [gap, wait] of gaps) {
      const r = check([entry(NOW + gap)], rec(last2), NOW);
      expect(r.fire).toEqual([]);
      expect(r.missed).toEqual([]);
      expect(r.wait).toBe(wait);
    }
  });

  it('waits for the nearest future reminder', () => {
    const r = check([entry(NOW + 20_000, 'far'), entry(NOW + 5_000, 'near')], rec(NOW - MIN), NOW);
    expect(r.wait).toBe(5_000);
  });

  it('never exceeds MAX_WAIT_MS, even with no entries', () => {
    expect(check([], rec(NOW - MIN), NOW).wait).toBe(MAX_WAIT_MS);
    expect(check([], emptyRecord(), NOW).wait).toBe(MAX_WAIT_MS);
  });
});

describe('check: fired keys', () => {
  it('never fires a key twice across repeated checks', () => {
    const e = entry(NOW + 1000);
    let record = rec(NOW);
    const fired: ReminderEntry[] = [];
    for (let t = NOW; t <= NOW + 10_000; t += 500) {
      const r = check([e], record, t);
      fired.push(...r.fire, ...r.missed);
      record = r.record;
    }
    expect(fired).toEqual([e]);
  });

  it('skips a key already in the record even when its time is in the window', () => {
    const e = entry(NOW - MIN);
    const r = check([e], rec(NOW - 5 * MIN, { fired: [e.key] }), NOW);
    expect(r.fire).toEqual([]);
    expect(r.missed).toEqual([]);
  });

  it('fires duplicate entries with the same key once', () => {
    const e = entry(NOW - MIN);
    const r = check([e, { ...e }], rec(NOW - 5 * MIN), NOW);
    expect(r.fire).toHaveLength(1);
  });

  it('does not mutate the input record', () => {
    const input = rec(NOW - 5 * MIN);
    const snapshot = JSON.stringify(input);
    check([entry(NOW - MIN)], input, NOW);
    expect(JSON.stringify(input)).toBe(snapshot);
  });
});

describe('check: sleep', () => {
  it('fires the fresh reminder and files the two older ones as missed', () => {
    const last = NOW - 3 * HOUR;
    const fresh = entry(NOW - 2 * MIN, 'fresh');
    const old1 = entry(NOW - 2 * HOUR, 'old1');
    const old2 = entry(NOW - 90 * MIN, 'old2');
    const r = check([old1, fresh, old2], rec(last), NOW);
    expect(r.fire).toEqual([fresh]);
    expect(r.missed).toEqual([old1, old2]);
    expect(r.record.missed).toEqual([old1, old2]);
    expect(r.record.lastCheck).toBe(NOW);
  });
});

describe('check: clock moved backward', () => {
  it('fires nothing, resets lastCheck, and fires a reminder in the replayed span once the clock passes it', () => {
    const oldLast = NOW;
    const now = NOW - HOUR;
    const between = entry(NOW - 30 * MIN, 'between');
    let r = check([between], rec(oldLast), now);
    expect(r.fire).toEqual([]);
    expect(r.missed).toEqual([]);
    expect(r.record.lastCheck).toBe(now);
    expect(r.wait).toBe(MAX_WAIT_MS);

    r = check([between], r.record, NOW - 29 * MIN);
    expect(r.fire).toEqual([between]);
  });

  it('does not fire even a reminder between the new now and old lastCheck on the rewind check itself', () => {
    const r = check([entry(NOW - 10 * MIN)], rec(NOW), NOW - 5 * MIN);
    expect(r.fire).toEqual([]);
    expect(r.record.lastCheck).toBe(NOW - 5 * MIN);
  });
});

describe('check: snoozed entries', () => {
  // A snooze fires only while its task is still open with a reminder: the task's own entry, long past.
  const task = (text: string) => entry(NOW - 5 * HOUR, text);
  it('fires a due snoozed entry and removes it from snoozed', () => {
    const s = entry(NOW - MIN, 'snoozed');
    const r = check([task('snoozed')], rec(NOW - 5 * MIN, { snoozed: [s] }), NOW);
    expect(r.fire).toEqual([s]);
    expect(r.record.snoozed).toEqual([]);
  });

  it('keeps a future snoozed entry and waits for it', () => {
    const s = entry(NOW + 10_000, 'later');
    const r = check([], rec(NOW - MIN, { snoozed: [s] }), NOW);
    expect(r.fire).toEqual([]);
    expect(r.record.snoozed).toEqual([s]);
    expect(r.wait).toBe(10_000);
  });

  it('handles a due and a future snoozed entry together', () => {
    const due = entry(NOW - MIN, 'due');
    const later = entry(NOW + HOUR, 'later');
    const r = check([task('due'), task('later')], rec(NOW - 5 * MIN, { snoozed: [due, later] }), NOW);
    expect(r.fire).toEqual([due]);
    expect(r.record.snoozed).toEqual([later]);
  });

  // schedule.ts line ~58: the snoozed filter (`s.at > now`) runs even on the first run, and
  // the fire loop is skipped when lastCheck is null, so a due snooze is dropped without firing.
  it('does not lose a snoozed entry that came due before the first check', () => {
    const s = entry(NOW - MIN, 'snoozed');
    const r = check([], emptyRecord(), NOW);
    const withSnooze = check([task('snoozed')], { ...r.record, lastCheck: null, snoozed: [s] }, NOW);
    expect(withSnooze.fire.length + withSnooze.record.snoozed.length).toBeGreaterThan(0);
  });
});

describe('check: caps', () => {
  it('keeps at most 2000 fired keys and 200 missed entries after many checks', () => {
    const base = NOW - 10 * HOUR;
    const entries: ReminderEntry[] = [];
    for (let i = 0; i < 2500; i++) entries.push(entry(base + (i + 1) * 1000, `t${i}`, 'big.md', i));
    let record = rec(base);
    // Step through in large jumps so most reminders are older than FRESH_MS when seen.
    for (let t = base + HOUR; t <= base + 10 * HOUR; t += HOUR) {
      record = check(entries, record, t).record;
      expect(record.fired.length).toBeLessThanOrEqual(2000);
      expect(record.missed.length).toBeLessThanOrEqual(200);
    }
    record = check(entries, record, NOW).record;
    expect(record.fired.length).toBeLessThanOrEqual(2000);
    expect(record.missed.length).toBeLessThanOrEqual(200);
    expect(record.fired.length).toBe(2000);
    expect(record.missed.length).toBe(200);
  });

  it('keeps the newest keys when trimming', () => {
    const base = NOW - HOUR;
    const entries = Array.from({ length: 2100 }, (_, i) => entry(base + i + 1, `n${i}`));
    const r = check(entries, rec(base), base + 3000);
    expect(r.record.fired).toHaveLength(2000);
    expect(r.record.fired[1999]).toBe(entries[2099].key);
  });
});

describe('check: performance', () => {
  it('handles 50,000 entries in under 50 ms', () => {
    const entries = Array.from({ length: 50_000 }, (_, i) => entry(NOW + 1000 + i * 10, `t${i}`, `n${i % 100}.md`, i));
    const record = rec(NOW - MIN, { fired: Array.from({ length: 2000 }, (_, i) => `k${i}`) });
    check(entries, record, NOW);
    const start = performance.now();
    check(entries, record, NOW);
    expect(performance.now() - start).toBeLessThan(budgetMs(50));
  });
});

describe('parseRecord', () => {
  it('returns an empty record for null, empty and invalid JSON', () => {
    for (const raw of [null, '', '{nope', 'undefined']) expect(parseRecord(raw)).toEqual(emptyRecord());
  });

  it('returns defaults for JSON of the wrong shape or types', () => {
    for (const raw of ['null', '42', '"str"', '[]', '{}', '{"lastCheck":"x","fired":"y","missed":3,"snoozed":{}}']) {
      expect(parseRecord(raw)).toEqual(emptyRecord());
    }
  });

  it('filters bad entries and keys', () => {
    const good = entry(5, 'ok');
    const raw = JSON.stringify({
      lastCheck: 123,
      fired: ['a', 1, null, 'b'],
      missed: [good, { key: 'x' }, { at: 1 }, null, 'str', { key: 2, at: 3 }],
      snoozed: [good, 7],
    });
    expect(parseRecord(raw)).toEqual({ lastCheck: 123, fired: ['a', 'b'], missed: [good], snoozed: [good] });
  });

  it('round-trips a record', () => {
    const r = rec(NOW, { fired: ['k'], missed: [entry(1)], snoozed: [entry(2)] });
    expect(parseRecord(JSON.stringify(r))).toEqual(r);
  });
});

describe('check: edits after a reminder fired', () => {
  it('does not fire again when the task text changes within the look-back window', async () => {
    const { reminderKey } = await import('@/features/panes/tasks/reminders/schedule');
    const at = NOW - 3 * MIN;
    const first = { key: reminderKey('Note.md', 'Call the plumber', at), at, path: 'Note.md', line: 2, text: 'Call the plumber' };
    const r1 = check([first], { lastCheck: at - MIN, fired: [], missed: [], snoozed: [] }, at + 1000);
    expect(r1.fire).toHaveLength(1);
    const edited = { ...first, key: reminderKey('Note.md', 'Call the plumber about the leak', at), text: 'Call the plumber about the leak' };
    const r2 = check([edited], r1.record, NOW);
    expect(r2.fire).toEqual([]);
    expect(r2.missed).toEqual([]);
  });
});
