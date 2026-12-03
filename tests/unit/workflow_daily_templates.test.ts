import { describe, expect, it } from 'vitest';
import { adjacentDay, dailyNotePath, indexDailyNotes, monthGrid, parseDailyPath } from '@/features/workflow/daily/dailyLogic';
import { dayjs } from '@/features/workflow/shared/dates';
import { applyTemplate, mergeProperties, propertiesEdit, splitTemplate } from '@/features/workflow/templates/applyTemplate';
import { uniqueNoteName } from '@/features/workflow/unique/uniqueName';

const d = new Date(2026, 11, 3, 14, 5, 9);

describe('daily note paths', () => {
  it('formats nested folder formats', () => {
    expect(dailyNotePath(d, { format: 'YYYY/MM/YYYY-MM-DD', folder: 'Journal' })).toBe('Journal/2026/12/2026-12-03.md');
    expect(dailyNotePath(d, { format: 'YYYY-MM-DD', folder: '' })).toBe('2026-12-03.md');
    expect(dailyNotePath(d, { format: '', folder: '/' })).toBe('2026-12-03.md');
  });
  it('supports escaped text and week tokens', () => {
    expect(dailyNotePath(d, { format: '[Week] ww, YYYY', folder: '' })).toMatch(/^Week \d+, 2026\.md$/);
    expect(dailyNotePath(d, { format: 'gggg-[W]WW', folder: '' })).toBe('2026-W49.md');
  });
  it('parses paths back to dates', () => {
    const cfg = { format: 'YYYY/MM/YYYY-MM-DD', folder: 'Journal' };
    expect(parseDailyPath('Journal/2026/12/2026-12-03.md', cfg)?.format('YYYY-MM-DD')).toBe('2026-12-03');
    expect(parseDailyPath('Journal/2026/12/notes.md', cfg)).toBeNull();
    expect(parseDailyPath('Other/2026/12/2026-12-03.md', cfg)).toBeNull();
    expect(parseDailyPath('Journal/2026/12/2026-12-03.txt', cfg)).toBeNull();
  });
  it('indexes daily notes and finds neighbours', () => {
    const cfg = { format: 'YYYY-MM-DD', folder: 'Daily' };
    const idx = indexDailyNotes(['Daily/2026-12-01.md', 'Daily/2026-12-05.md', 'Daily/2026-12-09.md', 'Daily/readme.md', 'x.md'], cfg);
    expect([...idx.keys()]).toEqual(['2026-12-01', '2026-12-05', '2026-12-09']);
    expect(adjacentDay(idx.keys(), '2026-12-05', -1)).toBe('2026-12-01');
    expect(adjacentDay(idx.keys(), '2026-12-05', 1)).toBe('2026-12-09');
    expect(adjacentDay(idx.keys(), '2026-12-03', 1)).toBe('2026-12-05');
    expect(adjacentDay(idx.keys(), '2026-12-09', 1)).toBeNull();
    expect(adjacentDay(idx.keys(), '2026-12-01', -1)).toBeNull();
  });
});

describe('month grid', () => {
  it('has six Monday-first weeks covering the month', () => {
    const g = monthGrid(dayjs('2026-12-15'), 1);
    expect(g).toHaveLength(6);
    expect(g[0].days[0].key).toBe('2026-11-30');
    
    expect(g.flatMap((w) => w.days).filter((c) => c.inMonth)).toHaveLength(31);
    expect(g[0].weekNumber).toBe(49);
  });
  it('starts on Sunday when asked', () => {
    expect(monthGrid(dayjs('2026-12-15'), 0)[0].days[0].key).toBe('2026-11-29');
  });
});

describe('applyTemplate', () => {
  const ctx = { title: 'My note', now: d, dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' };
  it('expands the basic variables', () => {
    expect(applyTemplate('# {{title}}\n{{date}} {{time}}', ctx)).toBe('# My note\n2026-12-03 14:05');
  });
  it('expands formatted variables', () => {
    expect(applyTemplate('{{date:dddd, MMMM Do YYYY}} / {{time:hh:mm:ss a}}', ctx)).toBe('Thursday, December 3rd 2026 / 02:05:09 pm');
  });
  it('tolerates spaces and case, and keeps unknown text', () => {
    expect(applyTemplate('{{ Title }} {{foo}} {{date : YYYY}}', ctx)).toBe('My note {{foo}} 2026');
  });
  it('uses the note date for date and now for time', () => {
    const out = applyTemplate('{{date}} {{time}}', { ...ctx, date: new Date(2020, 0, 2) });
    expect(out).toBe('2020-01-02 14:05');
  });
});

describe('template properties', () => {
  it('splits frontmatter off the body', () => {
    const p = splitTemplate('---\ntags: [a]\n---\nBody {{title}}');
    expect(p.properties).toEqual({ tags: ['a'] });
    expect(p.body).toBe('Body {{title}}');
    expect(splitTemplate('plain').properties).toBeNull();
  });
  it('unites lists and keeps set scalars', () => {
    const fm: Record<string, unknown> = { tags: ['a'], status: 'done', empty: '' };
    mergeProperties(fm, { tags: ['b', 'a'], status: 'todo', empty: 'x', extra: 1 });
    expect(fm).toEqual({ tags: ['a', 'b'], status: 'done', empty: 'x', extra: 1 });
  });
  it('builds an edit for a note without and with frontmatter', () => {
    const e1 = propertiesEdit('Hello', { a: 1 })!;
    expect(e1).toEqual({ from: 0, to: 0, insert: '---\na: 1\n---\n' });
    const text = '---\ntags:\n  - x\n---\nBody';
    const e2 = propertiesEdit(text, { tags: ['y'] })!;
    const next = text.slice(0, e2.from) + e2.insert + text.slice(e2.to);
    expect(next.endsWith('---\nBody')).toBe(true);
    expect(next).toContain('- y');
    expect(propertiesEdit(text, { tags: ['x'] })).toBeNull();
    expect(propertiesEdit('---\n: bad: [\n---\nx', { a: 1 })).toBeNull();
  });
});

describe('uniqueNoteName', () => {
  it('formats the timestamp and increments on collision', () => {
    expect(uniqueNoteName('YYYYMMDDHHmm', d, () => false)).toBe('202612031405');
    const taken = new Set(['202612031405', '202612031405-2']);
    expect(uniqueNoteName('YYYYMMDDHHmm', d, (n) => taken.has(n))).toBe('202612031405-3');
  });
});
