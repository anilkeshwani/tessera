import { describe, expect, it } from 'vitest';
import { toRgb } from '@/features/diagrams/frameTheme';

describe('frame theme colors', () => {
  it('turns color(srgb) from color-mix into rgb or rgba for the engine', () => {
    expect(toRgb('color(srgb 0.603922 0.611765 0.643137 / 0.16)')).toBe('rgba(154, 156, 164, 0.16)');
    expect(toRgb('color(srgb 1 0 0)')).toBe('rgb(255, 0, 0)');
    expect(toRgb('rgb(27, 28, 31)')).toBe('rgb(27, 28, 31)');
  });
});
