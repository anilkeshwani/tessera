import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { colorDifference, contrast, DISTINCT_SYNTAX_COLORS, SYNTAX_COLORS } from '../codeSyntaxColors';

function palette(skin: string, scheme: string): Record<string, string> {
  const sheets = ['src/styles/tokens.css', ...(skin === 'default' ? [] : [`docs/skins/${skin}/theme.css`])];
  const tokens: Record<string, string> = {};
  for (const path of sheets) {
    const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const block of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!block[1].split(',').some(s => [':root', `.theme-${scheme}`].includes(s.trim()))) continue;
      for (const declaration of block[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) tokens[declaration[1]] = declaration[2].trim();
    }
  }
  const resolve = (key: string, depth = 0): string => {
    if (depth > 10) throw new Error(`Cyclic token ${key}`);
    const value = tokens[key];
    const variable = /^var\((--[\w-]+)\)$/.exec(value);
    return variable ? resolve(variable[1], depth + 1) : value;
  };
  return Object.fromEntries(['code-bg', ...SYNTAX_COLORS.map(s => `syntax-${s}`)].map(key => [key, resolve(`--${key}`)]));
}

describe('syntax palettes', () => {
  for (const skin of ['default', 'editorial', 'instrument', 'mosaic']) for (const scheme of ['light', 'dark']) it(`${skin} ${scheme} has readable and distinct syntax colors`, () => {
    const colors = palette(skin, scheme);
    for (const token of SYNTAX_COLORS) expect(contrast(colors[`syntax-${token}`], colors['code-bg']), token).toBeGreaterThanOrEqual(4.5);
    const distinct = skin === 'instrument' ? [...DISTINCT_SYNTAX_COLORS, 'type', 'property'] : DISTINCT_SYNTAX_COLORS;
    for (let i = 0; i < distinct.length; i++) for (let j = i + 1; j < distinct.length; j++) {
      expect(colorDifference(colors[`syntax-${distinct[i]}`], colors[`syntax-${distinct[j]}`]), `${distinct[i]} vs ${distinct[j]}`).toBeGreaterThanOrEqual(15);
    }
  });
});
