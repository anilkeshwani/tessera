import { describe, expect, it } from 'vitest';
import { normalizeCssClasses } from '@/editor/cssClasses';
import { DEFAULT_KEYBINDINGS } from '@/core/keybindings/defaults';
import { resolveRules } from '@/core/keybindings/engine';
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

describe('replace keys', () => {
  const keys = (os: 'mac' | 'windows') => resolveRules([{ source: 'default', rules: DEFAULT_KEYBINDINGS }], os).bindings.filter((b) => b.command === 'editor:replace').map((b) => b.key);
  // Cmd+H is Hide on macOS, so Apple platforms bind replace to Cmd+Option+F only.
  it('omits Mod+H on Apple platforms', () => expect(keys('mac')).toEqual(['alt+meta+f']));
  it('adds Ctrl+H elsewhere', () => expect(keys('windows')).toEqual(['ctrl+alt+f', 'ctrl+h']));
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
