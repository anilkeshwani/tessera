import { describe, expect, it } from 'vitest';
import {
  bucketTask, dayKey, displayTaskText, isValidDate, relativeDueLabel, parseTasks, setTaskDue, toggleTaskLine,
} from '../../src/features/panes/tasks/taskParser';

describe('parseTasks', () => {
  it('reads status characters and done state', () => {
    const tasks = parseTasks('- [ ] open\n- [x] done\n* [X] upper\n+ [/] doing\n1. [-] cancelled\n- [?] question');
    expect(tasks.map((t) => [t.status, t.done])).toEqual([
      [' ', false], ['x', true], ['X', true], ['/', false], ['-', true], ['?', false],
    ]);
    expect(tasks[0]).toMatchObject({ line: 0, text: 'open', heading: null });
  });

  it('ignores plain list items and malformed boxes', () => {
    expect(parseTasks('- item\n- [] no\n-[ ] no\n[ ] no')).toEqual([]);
  });

  it('reads emoji dates', () => {
    const [t] = parseTasks('- [ ] pay \u{1F4C5} 2026-12-31 ⏳ 2026-12-20 \u{1F6EB} 2026-12-01 ✅ 2026-12-30');
    expect(t.dates).toEqual({ due: '2026-12-31', scheduled: '2026-12-20', start: '2026-12-01', done: '2026-12-30' });
  });

  it('reads inline fields', () => {
    const [t] = parseTasks('- [ ] pay [due:: 2026-12-31] (scheduled:: 2026-12-20) [completion:: 2026-12-30]');
    expect(t.dates).toEqual({ due: '2026-12-31', scheduled: '2026-12-20', done: '2026-12-30' });
  });

  it('rejects invalid dates', () => {
    expect(isValidDate('2026-02-29')).toBe(false);
    expect(isValidDate('2028-02-29')).toBe(true);
    expect(isValidDate('2026-13-01')).toBe(false);
    const [t] = parseTasks('- [ ] a \u{1F4C5} 2026-02-30 [due:: 2026-00-10]');
    expect(t.dates).toEqual({});
  });

  it('records nesting and the parent heading', () => {
    const tasks = parseTasks('# Home\n- [ ] parent\n  - [ ] child\n    - [ ] grandchild\n  - [ ] sibling\n## Work\n- [ ] top');
    expect(tasks.map((t) => [t.line, t.parentLine, t.heading])).toEqual([
      [1, null, 'Home'], [2, 1, 'Home'], [3, 2, 'Home'], [4, 1, 'Home'], [6, null, 'Work'],
    ]);
  });

  it('skips fenced code blocks', () => {
    const src = '```md\n- [ ] in code\n```\n~~~\n- [ ] tilde\n~~~\n- [ ] real';
    expect(parseTasks(src).map((t) => t.text)).toEqual(['real']);
  });
});

describe('bucketTask', () => {
  const at = (due?: string, done = false) => ({ done, dates: due ? { due } : {} });
  it('sorts by day', () => {
    expect(bucketTask(at('2026-12-06'), '2026-12-07')).toBe('overdue');
    expect(bucketTask(at('2026-12-07'), '2026-12-07')).toBe('today');
    expect(bucketTask(at('2026-12-14'), '2026-12-07')).toBe('upcoming');
    expect(bucketTask(at('2026-12-15'), '2026-12-07')).toBe('later');
    expect(bucketTask(at(), '2026-12-07')).toBe('nodate');
    expect(bucketTask(at('2026-12-01', true), '2026-12-07')).toBe('done');
  });

  it('uses the calendar day of the given time zone', () => {
    const instant = new Date('2026-12-07T23:30:00Z');
    expect(dayKey(instant, 'UTC')).toBe('2026-12-07');
    expect(dayKey(instant, 'Asia/Tokyo')).toBe('2026-12-08');
    expect(dayKey(instant, 'America/Los_Angeles')).toBe('2026-12-07');
    const task = at('2026-12-07');
    expect(bucketTask(task, dayKey(instant, 'Asia/Tokyo'))).toBe('overdue');
    expect(bucketTask(task, dayKey(instant, 'America/Los_Angeles'))).toBe('today');
  });

  it('counts across a daylight saving change by calendar day', () => {
    expect(bucketTask(at('2027-03-15'), '2027-03-13')).toBe('upcoming');
    expect(bucketTask(at('2027-03-20'), '2027-03-13')).toBe('upcoming');
    expect(bucketTask(at('2027-03-21'), '2027-03-13')).toBe('later');
  });
});

describe('line rewrites', () => {
  it('toggles and stamps a done date', () => {
    expect(toggleTaskLine('  - [ ] pay', '2026-12-07')).toBe('  - [x] pay ✅ 2026-12-07');
    expect(toggleTaskLine('  - [x] pay ✅ 2026-12-07')).toBe('  - [ ] pay');
    expect(toggleTaskLine('- [ ] pay')).toBe('- [x] pay');
    expect(toggleTaskLine('plain')).toBe('plain');
  });

  it('sets and clears due dates in the existing convention', () => {
    expect(setTaskDue('- [ ] pay', '2026-12-31')).toBe('- [ ] pay \u{1F4C5} 2026-12-31');
    expect(setTaskDue('- [ ] pay \u{1F4C5} 2026-12-01 #x', '2026-12-31')).toBe('- [ ] pay \u{1F4C5} 2026-12-31 #x');
    expect(setTaskDue('- [ ] pay [due:: 2026-12-01]', '2026-12-31')).toBe('- [ ] pay [due:: 2026-12-31]');
    expect(setTaskDue('- [ ] pay [due:: 2026-12-01]', null)).toBe('- [ ] pay');
    expect(setTaskDue('- [ ] pay \u{1F4C5} 2026-12-01', null)).toBe('- [ ] pay');
  });
});

describe('displayTaskText', () => {
  it('strips emoji dates and date fields', () => {
    expect(displayTaskText('Pay rent \u{1F4C5} 2026-11-27')).toBe('Pay rent');
    expect(displayTaskText('Buy milk [due:: 2026-12-01] now')).toBe('Buy milk now');
    expect(displayTaskText('Call (scheduled:: 2026-12-01) ✅ 2026-12-02')).toBe('Call');
    expect(displayTaskText('Keep [[link]] and #tag')).toBe('Keep [[link]] and #tag');
  });
  it('is empty for blank and date-only tasks, which the pane skips', () => {
    expect(displayTaskText('')).toBe('');
    expect(displayTaskText('  \u{1F4C5} 2026-11-27 ')).toBe('');
  });
});

describe('relativeDueLabel', () => {
  it('labels dates relative to today', () => {
    const today = '2026-12-07';
    expect(relativeDueLabel('2026-12-07', today)).toBe('Today');
    expect(relativeDueLabel('2026-12-08', today)).toBe('Tomorrow');
    expect(relativeDueLabel('2026-12-06', today)).toBe('Yesterday');
    expect(relativeDueLabel('2026-12-02', today)).toBe('5d ago');
    expect(relativeDueLabel('2026-12-11', today)).toBe('Fri');
    expect(relativeDueLabel('2026-12-25', today)).toBe('Dec 25');
    expect(relativeDueLabel('2027-01-03', today)).toBe('Jan 3, 2027');
  });
});
