import { describe, expect, it } from 'vitest';
import { createRows, evaluateBase, parseBase, serializeBase } from '@/features/bases/engine';
import { parseForType } from '@/features/bases/values';
import { CALCULATIONS, CHIP_COLORS, editTessera, formatNumber, hashColor, optionColor, setCalculation, tesseraOptions } from '@/features/bases/viewOptions';
import { makeSource } from './bases_testkit';

const BASE = `# Top comment.
filters: file.inFolder("Tracker")
x-sync:
  revision: 7
views:
  - type: table
    name: Main
    # view comment
    order:
      - file.name
      - status
      - done
    pluginOptions:
      density: compact
    tessera:
      futureKey: 1
      wrap:
        - status
`;

describe('tessera view options', () => {
  it('round-trips tessera keys next to unknown keys and comments', () => {
    const def = parseBase(BASE);
    const view = def.views[0];
    expect(tesseraOptions(view).wrap).toEqual(['status']);
    editTessera(view, (t) => {
      t.columnTypes = { status: 'select' };
      t.optionColors = { status: { Done: 'green' } };
    });
    const text = serializeBase(def, BASE);
    for (const kept of ['# Top comment.', 'x-sync:', 'revision: 7', '# view comment', 'pluginOptions:', 'density: compact', 'futureKey: 1']) expect(text).toContain(kept);
    const again = parseBase(text).views[0];
    expect(tesseraOptions(again)).toMatchObject({ futureKey: 1, wrap: ['status'], columnTypes: { status: 'select' }, optionColors: { status: { Done: 'green' } } });
  });

  it('drops empty tessera entries and the whole map when nothing is left', () => {
    const def = parseBase('views:\n  - type: table\n    name: A\n    tessera:\n      wrap:\n        - x\n');
    const view = def.views[0];
    editTessera(view, (t) => (t.wrap = []));
    expect(view.tessera).toBeUndefined();
    expect(serializeBase(def)).not.toContain('tessera');
  });

  it('gives every option a stable tinted color unless one is stored', () => {
    expect(hashColor('Done')).toBe(hashColor('Done'));
    expect(CHIP_COLORS).toContain(hashColor('Done'));
    const many = new Set(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].map(hashColor));
    expect(many.has('gray')).toBe(false);
    expect(many.size).toBeGreaterThan(3);
    const def = parseBase('views:\n  - type: table\n    name: A\n    tessera:\n      optionColors:\n        status:\n          Done: gray\n          Odd: not-a-color\n');
    expect(optionColor(def.views[0], 'status', 'Done')).toBe('gray');
    expect(optionColor(def.views[0], 'status', 'Odd')).toBe(hashColor('Odd'));
  });

  it('formats numbers', () => {
    expect(formatNumber(1234.5, 'commas')).toBe('1,234.5');
    expect(formatNumber(0.256, 'percent')).toBe('25.6%');
    expect(formatNumber(3, 'decimal2')).toBe('3.00');
    expect(formatNumber(0.1 + 0.2, undefined)).toBe('0.3');
  });
});

describe('custom calculations', () => {
  const notes = [
    { path: 'T/a.md', fm: { done: true, n: 1 } },
    { path: 'T/b.md', fm: { done: false, n: 2 } },
    { path: 'T/c.md', fm: { done: true } },
    { path: 'T/d.md', fm: { n: 4 } },
  ];
  const source = makeSource(notes);
  const rows = createRows(source);

  it('writes Count and Percent checked as summary formulas the engine evaluates', () => {
    const def = parseBase('views:\n  - type: table\n    name: A\n    order:\n      - file.name\n      - done\n      - n\n');
    setCalculation(def, def.views[0], 'done', 'Percent checked');
    setCalculation(def, def.views[0], 'n', 'Count');
    const text = serializeBase(def);
    expect(text).toMatch(/^summaries:\n/m);
    const fresh = parseBase(text);
    const r = evaluateBase(fresh, 0, rows, { source });
    const val = (id: string) => r.summaries[r.columns.findIndex((c) => c.id === id)]?.value;
    expect(val('n')).toBe(4);
    // Two of the four rows are checked; a row without the property counts as unchecked.
    expect(val('done')).toBe(50);
  });

  it('adds a formula once and clears the view entry', () => {
    const def = parseBase('views:\n  - type: table\n    name: A\n');
    setCalculation(def, def.views[0], 'n', 'Count');
    setCalculation(def, def.views[0], 'm', 'Count');
    expect(Object.keys(def.summaries)).toEqual(['Count']);
    expect(def.summaries.Count).toBe(CALCULATIONS.find((c) => c.name === 'Count')!.formula);
    setCalculation(def, def.views[0], 'n', null);
    setCalculation(def, def.views[0], 'm', null);
    expect(def.views[0].summaries).toBeUndefined();
  });
});

describe('parseForType', () => {
  it('parses typed text into stored values', () => {
    expect(parseForType('number', '1,250')).toBe(1250);
    expect(parseForType('number', '$3.5')).toBe(3.5);
    expect(parseForType('number', 'abc')).toBeNull();
    expect(parseForType('checkbox', 'yes')).toBe(true);
    expect(parseForType('checkbox', 'no')).toBe(false);
    expect(parseForType('date', '2026-7-4')).toBe('2026-07-04');
    expect(parseForType('datetime', '2026-07-04 09:30')).toBe('2026-07-04T09:30');
    expect(parseForType('tags', '#a, b')).toEqual(['a', 'b']);
    expect(parseForType('multiselect', 'x,y')).toEqual(['x', 'y']);
    expect(parseForType('text', '  hi ')).toBe('hi');
    expect(parseForType('text', '   ')).toBeUndefined();
  });
});
