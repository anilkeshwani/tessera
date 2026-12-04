import { LINK_TYPE_COLOR_TOKENS } from '@/core/metadata/linkTypes';
import type { GraphTheme, Rgba } from './types';

/**
 * Resolves CSS colors (including `hsl(var(...))`, `rgb(r g b / a)` and named colors) to RGBA by
 * letting the browser compute them and then painting one pixel, so no color syntax is parsed here.
 */
export class ColorResolver {
  private probe: HTMLElement;
  private ctx: CanvasRenderingContext2D | null;
  private cache = new Map<string, Rgba>();

  constructor(private host: HTMLElement) {
    this.probe = document.createElement('span');
    this.probe.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;visibility:hidden;pointer-events:none';
    host.appendChild(this.probe);
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    this.ctx = c.getContext('2d', { willReadFrequently: true });
  }

  /** Resolves a CSS color expression in the host's cascade. */
  resolve(expr: string, fallback: Rgba = [0.5, 0.5, 0.5, 1]): Rgba {
    this.probe.style.color = '';
    this.probe.style.color = expr;
    const computed = getComputedStyle(this.probe).color;
    return this.parse(computed) ?? fallback;
  }

  /** Converts any color string the 2D canvas understands. */
  parse(color: string): Rgba | null {
    if (!color) return null;
    const hit = this.cache.get(color);
    if (hit) return hit;
    const ctx = this.ctx;
    if (!ctx) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000';
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    const a = d[3] / 255;
    // getImageData returns unpremultiplied values, rounded; good enough for display colors.
    const out: Rgba = a ? [d[0] / 255, d[1] / 255, d[2] / 255, a] : [0, 0, 0, 0];
    if (this.cache.size > 256) this.cache.clear();
    this.cache.set(color, out);
    return out;
  }

  readTheme(): GraphTheme {
    const style = getComputedStyle(this.host);
    const v = (name: string, fb: Rgba): Rgba => {
      const c = this.resolve(`var(${name})`, fb);
      // Optional companion variable "--x-opacity" scales alpha, since token colors are opaque.
      const op = parseFloat(style.getPropertyValue(`${name}-opacity`));
      return Number.isFinite(op) ? [c[0], c[1], c[2], c[3] * op] : c;
    };
    return {
      bg: v('--gr-bg', [1, 1, 1, 1]),
      line: v('--gr-line', [0.5, 0.5, 0.5, 0.35]),
      lineHighlight: v('--gr-line-highlight', [0.4, 0.3, 0.9, 1]),
      text: v('--gr-text', [0.1, 0.1, 0.1, 1]),
      accent: v('--gr-accent', [0.4, 0.3, 0.9, 1]),
      note: v('--gr-node', [0.5, 0.5, 0.5, 1]),
      unresolved: v('--gr-node-unresolved', [0.6, 0.6, 0.6, 0.6]),
      attachment: v('--gr-node-attachment', [0.8, 0.6, 0.2, 1]),
      tag: v('--gr-node-tag', [0.2, 0.7, 0.4, 1]),
      linkTypes: LINK_TYPE_COLOR_TOKENS.map((t) => this.resolve(`var(${t})`, [0.4, 0.5, 0.9, 1])),
      glazes: Array.from({ length: 9 }, (_, k) => this.resolve(`var(--glaze-${k + 1})`, [0.5, 0.5, 0.5, 1])),
      font: style.getPropertyValue('--gr-font').trim() || style.fontFamily || 'sans-serif',
      labelFont: style.getPropertyValue('--gr-label-font').trim() || style.getPropertyValue('--gr-font').trim() || style.fontFamily || 'sans-serif',
      nodeRadius: Math.max(0, parseFloat(style.getPropertyValue('--gr-node-radius')) || 0),
      captions: style.getPropertyValue('--gr-captions').trim() === '1',
      captionFont: style.getPropertyValue('--gr-caption-font').trim() || `500 12px ${style.getPropertyValue('--gr-font').trim() || 'sans-serif'}`,
      captionSpacing: parseFloat(style.getPropertyValue('--gr-caption-spacing')) || 0,
      captionColor: v('--gr-caption-color', [0.4, 0.4, 0.4, 1]),
      labelThreshold: parseFloat(style.getPropertyValue('--gr-label-threshold')) || 4.2,
      nodeBase: parseFloat(style.getPropertyValue('--gr-node-base')) || 3,
      nodeSpread: parseFloat(style.getPropertyValue('--gr-node-spread')) || 1.9,
      nodeRank: style.getPropertyValue('--gr-node-rank').trim() === '1',
    };
  }

  dispose(): void {
    this.probe.remove();
  }
}
