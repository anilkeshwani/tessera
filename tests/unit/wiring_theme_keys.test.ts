import { describe, expect, it } from 'vitest';
import { normalizeCssClasses } from '@/editor/cssClasses';
import { replaceHotkeys } from '@/editor/replaceHotkeys';
import { mermaidThemeVariables } from '@/ui/mermaidTheme';

describe('normalizeCssClasses', () => {
  it('accepts a list', () => expect(normalizeCssClasses(['wide', 'cards'])).toEqual(['wide', 'cards']));
  it('splits a single string on commas and whitespace', () => expect(normalizeCssClasses('wide, cards  big')).toEqual(['wide', 'cards', 'big']));
  it('drops empties, non-strings and duplicates', () => expect(normalizeCssClasses(['a', '', 3, null, 'a', ' b '])).toEqual(['a', 'b']));
  it('returns nothing for other values', () => {
    expect(normalizeCssClasses(undefined)).toEqual([]);
    expect(normalizeCssClasses(42)).toEqual([]);
  });
});

describe('replaceHotkeys', () => {
  it('omits Mod+H on Apple platforms', () => expect(replaceHotkeys(true)).toEqual(['Mod+Alt+f']));
  it('keeps Mod+H elsewhere', () => expect(replaceHotkeys(false)).toEqual(['Mod+Alt+f', 'Mod+h']));
});

describe('mermaidThemeVariables', () => {
  const tokens: Record<string, string> = { '--bg-primary': ' #111 ', '--text-normal': '#eee', '--text-accent': '#a0f', '--border-strong': '#444', '--font-text': 'Inter, sans-serif' };
  const vars = mermaidThemeVariables((n) => tokens[n] ?? '');
  it('reads tokens', () => {
    expect(vars.background).toBe('#111');
    expect(vars.textColor).toBe('#eee');
    expect(vars.primaryBorderColor).toBe('#444');
    expect(vars.fontFamily).toBe('Inter, sans-serif');
    expect(vars.activationBkgColor).toBe('#a0f');
  });
  it('falls back when a token is missing', () => expect(vars.lineColor).toBe('#63656d'));
});
