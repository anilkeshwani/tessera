export const SYNTAX_COLORS = ['keyword', 'string', 'number', 'atom', 'regexp', 'comment', 'function', 'property', 'type', 'tag', 'attr', 'attrval', 'variable', 'operator', 'special'];
export const DISTINCT_SYNTAX_COLORS = ['keyword', 'string', 'number', 'function', 'comment'];

export function rgb(color: string): number[] {
  if (color.startsWith('#')) return color.slice(1).match(/../g)!.map(c => parseInt(c, 16) / 255);
  return color.match(/[\d.]+/g)!.slice(0, 3).map(c => Number(c) / 255);
}
const linear = (x: number) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
const luminance = (color: string) => rgb(color).map(linear).reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
export function contrast(a: string, b: string): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

function lab(color: string): number[] {
  const [r, g, b] = rgb(color).map(linear);
  const f = (v: number) => v > 216 / 24389 ? Math.cbrt(v) : (24389 / 27 * v + 16) / 116;
  const x = f((r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047);
  const y = f(r * 0.2126729 + g * 0.7151522 + b * 0.072175);
  const z = f((r * 0.0193339 + g * 0.119192 + b * 0.9503041) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/** CIE76 distance in D65 Lab; 15 leaves more separation than a just noticeable difference. */
export function colorDifference(a: string, b: string): number {
  const x = lab(a), y = lab(b);
  return Math.hypot(...x.map((v, i) => v - y[i]));
}
