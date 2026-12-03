import { describe, expect, it } from 'vitest';
import { MathWidget } from '@/editor/live/widgets';

describe('MathWidget estimated height', () => {
  it('reserves more room for tall rows and for more rows', () => {
    const flat = new MathWidget('a + b', true).estimatedHeight;
    const frac = new MathWidget('\\frac{a}{b}', true).estimatedHeight;
    const rows = new MathWidget('\\frac{a}{b} \\\\ \\frac{c}{d} \\\\ \\frac{e}{f}', true).estimatedHeight;
    expect(frac).toBeGreaterThan(flat);
    expect(rows).toBeGreaterThan(frac * 2);
  });
  it('leaves inline math to the line height', () => {
    expect(new MathWidget('x', false).estimatedHeight).toBe(-1);
  });
});
