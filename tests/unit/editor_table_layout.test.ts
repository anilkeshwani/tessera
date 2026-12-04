import { describe, expect, it } from 'vitest';
import { fitTableColumns, tableDisplayText } from '@/editor/live/tableLayout';

const fit = (columns: { natural: number; minimum: number }[], saved: number[] = [], available = 640) => fitTableColumns(columns, saved, available, 80, 1200);

describe('adaptive table widths', () => {
  it('keeps labels on one line and gives prose the remaining text column', () => {
    expect(fit([{ natural: 160, minimum: 160 }, { natural: 1000, minimum: 150 }])).toEqual([160, 480]);
  });
  it('shares space between prose columns and stops growing at natural width', () => {
    expect(fit([{ natural: 900, minimum: 150 }, { natural: 1000, minimum: 150 }])).toEqual([320, 320]);
    expect(fit([{ natural: 180, minimum: 150 }, { natural: 1000, minimum: 150 }])).toEqual([180, 460]);
  });
  it('stays compact when every cell fits', () => {
    expect(fit([{ natural: 90, minimum: 90 }, { natural: 120, minimum: 120 }])).toEqual([90, 120]);
    expect(fit([{ natural: 52, minimum: 52 }], [20])).toEqual([52]);
  });
  it('overflows only after the minimum widths exhaust the space', () => {
    expect(fit(Array(5).fill({ natural: 900, minimum: 150 }))).toEqual(Array(5).fill(150));
  });
  it('keeps a saved column fixed while other columns adapt and clamps saved values', () => {
    const columns = Array(2).fill({ natural: 1000, minimum: 150 });
    expect(fit(columns, [200])).toEqual([200, 440]);
    expect(fit(columns, [200], 400)).toEqual([200, 200]);
    expect(fit(columns, [5, 9000])).toEqual([80, 1200]);
    expect(fit(columns, [])).toEqual([320, 320]);
  });
  it('measures link labels and portable breaks without counting link destinations', () => {
    expect(tableDisplayText('**Small** [label](https://invented.invalid/long) [[Other\\|alias]]<br>`a\\|b`')).toBe('Small label alias\na|b');
  });
});
