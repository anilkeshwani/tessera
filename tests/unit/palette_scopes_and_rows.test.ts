import { describe, expect, it } from 'vitest';
import { buildRows, revealRow, stepOption } from '@/features/core/palette/rows';
import { pushRecent, RECENT_STORED } from '@/features/core/palette/recents';
import { cycleScope, parseScopedInput, scopeAfterBackspace, SCOPES } from '@/features/core/palette/scopes';

describe('parseScopedInput', () => {
  it('switches scope on a prefix as the first character and drops the prefix', () => {
    expect(parseScopedInput('>toggle', 'notes')).toEqual({ scope: 'commands', query: 'toggle', switched: true });
    expect(parseScopedInput('/', 'commands')).toEqual({ scope: 'notes', query: '', switched: true });
    expect(parseScopedInput('#intro', 'commands')).toEqual({ scope: 'headings', query: 'intro', switched: true });
    expect(parseScopedInput('@tide', 'notes')).toEqual({ scope: 'tags', query: 'tide', switched: true });
    expect(parseScopedInput(',font', 'commands')).toEqual({ scope: 'settings', query: 'font', switched: true });
  });

  it('keeps text unchanged when no prefix leads or the prefix names the current scope', () => {
    expect(parseScopedInput('toggle > x', 'commands')).toEqual({ scope: 'commands', query: 'toggle > x', switched: false });
    expect(parseScopedInput('/Projects', 'notes')).toEqual({ scope: 'notes', query: '/Projects', switched: false });
    expect(parseScopedInput('', 'tags')).toEqual({ scope: 'tags', query: '', switched: false });
  });

  it('gives every scope a distinct prefix and placeholder', () => {
    expect(new Set(SCOPES.map((s) => s.prefix)).size).toBe(SCOPES.length);
    expect(new Set(SCOPES.map((s) => s.placeholder)).size).toBe(SCOPES.length);
  });
});

describe('scope movement', () => {
  it('cycles forward and backward with wrap-around', () => {
    expect(cycleScope('commands')).toBe('notes');
    expect(cycleScope('settings')).toBe('commands');
    expect(cycleScope('commands', -1)).toBe('settings');
    expect(cycleScope('headings', -1)).toBe('notes');
  });

  it('returns to the opening scope on Backspace in an empty query only', () => {
    expect(scopeAfterBackspace('headings', 'commands', '')).toBe('commands');
    expect(scopeAfterBackspace('headings', 'commands', 'x')).toBeNull();
    expect(scopeAfterBackspace('commands', 'commands', '')).toBeNull();
  });
});

describe('pushRecent', () => {
  it('puts the newest first, removes the earlier copy and caps the list', () => {
    expect(pushRecent(['a', 'b', 'c'], 'b')).toEqual(['b', 'a', 'c']);
    expect(pushRecent([], 'a')).toEqual(['a']);
    const many = Array.from({ length: 30 }, (_, i) => `c${i}`);
    const out = pushRecent(many, 'new');
    expect(out).toHaveLength(RECENT_STORED);
    expect(out[0]).toBe('new');
    expect(pushRecent(['a', 'b', 'c'], 'd', 2)).toEqual(['d', 'a']);
  });
});

describe('buildRows', () => {
  const sections = [
    { id: 'recent', label: 'Recently used', items: ['r1', 'r2'] },
    { id: 'empty', label: 'Nothing', items: [] as string[] },
    { id: 'all', label: 'Commands', items: ['c1', 'c2', 'c3'] },
  ];

  it('puts a head before each non-empty section and numbers only the options', () => {
    const m = buildRows(sections);
    expect(m.rows.map((r) => (r.kind === 'head' ? `#${r.label}` : r.item))).toEqual(['#Recently used', 'r1', 'r2', '#Commands', 'c1', 'c2', 'c3']);
    expect(m.optionRows).toEqual([1, 2, 4, 5, 6]);
    const heads = m.rows.filter((r) => r.kind === 'head');
    expect(heads.map((h) => [h.firstOption, h.lastOption])).toEqual([[0, 1], [2, 4]]);
    m.rows.forEach((r, i) => r.kind === 'item' && expect(m.optionRows[r.option]).toBe(i));
  });

  it('renders no head for an unlabeled section and none for no sections', () => {
    expect(buildRows([{ id: 'x', items: ['a', 'b'] }]).rows).toHaveLength(2);
    expect(buildRows([]).rows).toEqual([]);
  });

  it('reveals the head when an option opens its section and the row itself otherwise', () => {
    const m = buildRows(sections);
    expect(revealRow(m, 0)).toBe(0);
    expect(revealRow(m, 1)).toBe(2);
    expect(revealRow(m, 2)).toBe(3);
    expect(revealRow(m, 3)).toBe(5);
  });

  it('steps through options with wrap-around and handles an empty list', () => {
    expect(stepOption(4, 5, 1)).toBe(0);
    expect(stepOption(0, 5, -1)).toBe(4);
    expect(stepOption(0, 0, 1)).toBe(0);
  });
});
