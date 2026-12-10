import { describe, expect, it } from 'vitest';
import { strengthOf } from '@/features/encryption/strength';

describe('password strength estimate', () => {
  it.each([
    ['', 'empty'],
    ['hunter2', 'weak'],
    ['password123!', 'weak'],
    ['violet anchor', 'weak'],
    ['aaaaaaaaaaaaaaaa', 'weak'],
    ['abcdefghijklmnop', 'weak'],
    ['violet anchor mosaic 42', 'fair'],
    ['violet anchor mosaic thunder', 'strong'],
    ['violet anchor mosaic thunder 42', 'strong'],
    ['q8#Vf2!xLm9@Tz4w', 'strong'],
    ['the the the the', 'weak'],
    ['cat dog cat dog', 'weak'],
    ['abababababababababab', 'weak'],
  ])('%j is %s', (pw, expected) => {
    expect(strengthOf(pw)).toBe(expected);
  });
});
