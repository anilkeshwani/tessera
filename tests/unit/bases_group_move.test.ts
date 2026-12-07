import { describe, expect, it } from 'vitest';
import { createRows, evaluateBase, LinkValue, parseBase, parsePropertyId } from '@/features/bases/engine';
import { groupMoveRefusal, noteGroupValue, planGroupMove, resolveGroupTarget } from '@/features/bases/groupMove';
import { makeSource } from './bases_testkit';

const ctx = { source: makeSource([
  { path: 'Alpha.md', fm: { status: 'Active' } },
  { path: 'Beta.md', fm: { status: 'Done', due: '2026-06-01T09:30:00+02:00' } },
  { path: 'Gamma.md', fm: { status: 'None' } },
  { path: 'Delta.md' },
  { path: 'Attachment.pdf' },
]) };
const result = evaluateBase(parseBase('views:\n  - type: table\n    groupBy: {property: note.status}\n'), 0, createRows(ctx.source), ctx);
const [active, done, literalNone, empty] = result.groups!;
const alpha = { group: active, row: active.rows[0] };
const beta = { group: done, row: done.rows[0] };
const gamma = { group: literalNone, row: literalNone.rows[0] };
const attachment = { group: empty, row: empty.rows.find((row) => row.path === 'Attachment.pdf')! };
const status = parsePropertyId('note.status');

describe('moving rows between groups', () => {
  it('resolves other groups by identity, including groups with the same label', () => {
    expect(resolveGroupTarget(alpha.group, undefined)).toBeUndefined();
    expect(resolveGroupTarget(alpha.group, active)).toBeUndefined();
    expect(resolveGroupTarget(literalNone, empty)).toBe(empty);
    expect(literalNone.label).toBe(empty.label);
  });

  it('writes the target value only for rows outside it', () => {
    expect(planGroupMove(alpha, done, [alpha, beta, gamma], true, status, 'select')).toEqual({ changes: [
      { path: 'Alpha.md', values: { status: 'Done' }, expected: { status: 'Active' } },
      { path: 'Gamma.md', values: { status: 'Done' }, expected: { status: 'None' } },
    ] });
    expect(planGroupMove(alpha, active, [alpha, beta], false, status, 'select')).toEqual({ changes: [] });
  });

  it('clears the property in the no-value group and preserves a literal None', () => {
    expect(planGroupMove(alpha, empty, [alpha], true, status, 'select')).toEqual({ changes: [
      { path: 'Alpha.md', values: { status: undefined }, expected: { status: 'Active' } },
    ] });
    expect(noteGroupValue(literalNone.key, gamma.row, 'status')).toBe('None');
  });

  it('preserves the stored date format and uses the Board link format', () => {
    expect(noteGroupValue(new Date('2026-06-01T07:30:00Z'), beta.row, 'due')).toBe('2026-06-01T09:30:00+02:00');
    expect(noteGroupValue(new LinkValue('Some note', 'Owner', '#Team', 'People/Some note.md'), undefined, 'owner'))
      .toBe('[[People/Some note#Team|Owner]]');
    expect(noteGroupValue(new LinkValue('https://example.invalid', undefined, '', null, true), undefined, 'site'))
      .toBe('https://example.invalid');
  });

  it('refuses a read-only database, formulas, file properties and list-valued groups', () => {
    expect(groupMoveRefusal(false, status, 'select', alpha.row)).toMatch(/read-only/);
    expect(groupMoveRefusal(true, parsePropertyId('formula.stage'), 'formula', alpha.row)).toMatch(/formula group/);
    for (const id of ['file.folder', 'file.name', 'file.tags']) {
      expect(groupMoveRefusal(true, parsePropertyId(id), 'file', alpha.row)).toMatch(/file property/);
    }
    for (const type of ['tags', 'multiselect', 'links'] as const) {
      expect(groupMoveRefusal(true, status, type, alpha.row)).toMatch(/list of values/);
    }
  });

  it('refuses the whole selection if a row cannot edit the property', () => {
    expect(planGroupMove(alpha, done, [alpha, attachment], true, status, 'select')).toEqual({
      refusal: 'Only notes with an editable group property can move between groups',
    });
  });
});
