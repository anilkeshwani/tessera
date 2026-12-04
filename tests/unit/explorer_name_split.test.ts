import { describe, expect, it } from 'vitest';
import { splitName } from '@/features/core/explorerName';

const px = (text: string) => text.length * 10;

describe('splitName', () => {
  it('returns null when the name fits', () => {
    expect(splitName('Attacks and Security', 200, px)).toBeNull();
  });

  it('keeps the last words in the tail, with their space, and whole words in the head', () => {
    const s = splitName('Attacks and Security Threats of Large Language Models', 400, px)!;
    expect(s.tail).toBe(' Language Models');
    expect(s.head.endsWith(' ')).toBe(false);
    expect(`${s.head}…${s.tail}`.length * 10).toBeLessThanOrEqual(400);
    expect('Attacks and Security Threats of Large Language Models'.startsWith(s.head)).toBe(true);
    expect(s.head.split(' ').every((w) => 'Attacks and Security Threats of Large'.split(' ').includes(w))).toBe(true);
  });

  it('cuts a single long word by characters and keeps a short tail', () => {
    const s = splitName('Supercalifragilisticexpialidocious', 150, px)!;
    expect(s.tail).toBe('expialidocious'.slice(-9));
    expect(s.head.length).toBeGreaterThan(0);
  });

  it('cuts the first word by characters when no whole word fits', () => {
    const s = splitName('Extraordinarily long first word then end', 120, px)!;
    expect(s.head.length).toBeGreaterThan(0);
    expect('Extraordinarily'.startsWith(s.head)).toBe(true);
  });
});
