/**
 * Curated colors and the default look of new shapes. Each color is a light and dark pair written
 * as `light-dark(light, dark)`, the form draw.io reads, so a shape drawn here is designed for both
 * schemes and opens the same in any recent draw.io editor. The dark half is derived from the
 * light ink so every palette keeps one consistent relationship between its fills and lines.
 */

export type Skin = 'mosaic' | 'editorial' | 'instrument' | 'vanilla';

export interface Swatch {
  name: string;
  /** Strong color, for lines, text and connectors: light and dark. */
  ink: [string, string];
  /** Quiet tint of the same hue, for fills: light and dark. */
  tint: [string, string];
}

const hex = (c: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as [number, number, number];
const toHex = (rgb: number[]) => '#' + rgb.map((n) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')).join('');
/** `a` mixed into `b`: amount 1 gives `a`. */
export const mix = (a: string, b: string, amount: number): string => {
  const x = hex(a);
  const y = hex(b);
  return toHex(x.map((v, i) => v * amount + y[i] * (1 - amount)));
};

const DARK_BASE = '#1d1d1c';
const luminance = (c: string) => hex(c).reduce((sum, v, i) => sum + [0.2126, 0.7152, 0.0722][i] * (v / 255) ** 2.2, 0);
/**
 * Light ink and tint; the dark pair is a lifted ink and a deep, low tint. Near-black inks (Ink,
 * Graphite) lift further, or their lines would sit at about 2:1 on a dark canvas.
 */
const sw = (name: string, ink: string, tint: string): Swatch => {
  const lifted = mix(ink, '#ffffff', 0.62);
  return { name, ink: [ink, luminance(lifted) < 0.22 ? mix(ink, '#ffffff', 0.3) : lifted], tint: [tint, mix(ink, DARK_BASE, 0.24)] };
};

export const ld = (pair: readonly [string, string]): string => `light-dark(${pair[0]}, ${pair[1]})`;

const MOSAIC: Swatch[] = [
  sw('Cobalt', '#2f55b4', '#e3e9f7'),
  sw('Celadon', '#4f8a6d', '#e3efe8'),
  sw('Verdigris', '#1c7e79', '#dcefed'),
  sw('Ochre', '#a26f12', '#f6ecd6'),
  sw('Oxblood', '#a2393f', '#f6e2e2'),
  sw('Aubergine', '#6f4c8f', '#ece4f3'),
  sw('Slate', '#56677a', '#e6eaef'),
  sw('Rose', '#b0506f', '#f6e3ea'),
  sw('Sienna', '#a85a25', '#f6e6da'),
];

const EDITORIAL: Swatch[] = [
  sw('Ink', '#2a2723', '#efece6'),
  sw('Vermilion', '#b8412c', '#f6e3dd'),
  sw('Prussian', '#26476b', '#e2e8ef'),
  sw('Moss', '#566b34', '#e9eddf'),
  sw('Umber', '#7a5634', '#f0e8de'),
  sw('Plum', '#6a3d5c', '#efe4eb'),
  sw('Teal', '#2f6b68', '#e0ecea'),
  sw('Gold', '#9c7a1c', '#f4edd7'),
  sw('Stone', '#6b665d', '#ecebe7'),
];

const INSTRUMENT: Swatch[] = [
  sw('Signal', '#c27a00', '#fbefd9'),
  sw('Graphite', '#2b2f33', '#e9ebec'),
  sw('Cyan', '#0d7d96', '#dcf0f4'),
  sw('Lime', '#5d8a10', '#e8f1d9'),
  sw('Red', '#c23b2e', '#f9e2df'),
  sw('Violet', '#5b4bc4', '#e8e5f8'),
  sw('Blue', '#2463c7', '#e0e9f8'),
  sw('Magenta', '#b03a8c', '#f6e0ef'),
  sw('Steel', '#5e6b78', '#e7eaed'),
];

const VANILLA: Swatch[] = [
  sw('Blue', '#2f6fd6', '#e2ecfb'),
  sw('Green', '#2f8a55', '#e0f1e6'),
  sw('Yellow', '#b38a00', '#fbf2d2'),
  sw('Orange', '#c9671a', '#fbe9da'),
  sw('Red', '#c9403a', '#f9e2e0'),
  sw('Purple', '#7b4fc4', '#eee6f9'),
  sw('Pink', '#c2477f', '#f9e2ec'),
  sw('Teal', '#1f8282', '#dcefee'),
  sw('Gray', '#5f6670', '#eceef1'),
];

export const PALETTES: Record<Skin, Swatch[]> = { mosaic: MOSAIC, editorial: EDITORIAL, instrument: INSTRUMENT, vanilla: VANILLA };

/** Neutrals every palette offers beside its hues, light to dark, each with its dark-scheme pair. */
export const NEUTRALS: { name: string; pair: [string, string] }[] = [
  { name: 'Paper', pair: ['#ffffff', '#262624'] },
  { name: 'Mist', pair: ['#f4f4f2', '#2e2e2b'] },
  { name: 'Silver', pair: ['#d9d9d6', '#4a4a46'] },
  { name: 'Pewter', pair: ['#9a9a96', '#8a8a85'] },
  { name: 'Iron', pair: ['#5c5c58', '#b4b4ae'] },
  { name: 'Carbon', pair: ['#1f1f1d', '#ecebe8'] },
];

/** Label text on light fills and its dark-scheme pair. */
export const TEXT: [string, string] = ['#1f1f1d', '#ecebe8'];
const LINE: [string, string] = ['#5c5c58', '#a9a9a3'];

export function skinOf(themeName: string | undefined): Skin {
  switch (themeName) {
    case 'builtin:editorial':
      return 'editorial';
    case 'builtin:instrument':
      return 'instrument';
    case '':
      return 'vanilla';
    default:
      // Mosaic is the default when nothing is stored, and the palette for vault themes.
      return themeName === undefined || themeName === 'builtin:mosaic' ? 'mosaic' : 'vanilla';
  }
}

export interface DesignPreset {
  id: string;
  name: string;
  vertex: Record<string, string>;
  edge: Record<string, string>;
}

/** Fallbacks after the theme's font, for editors and images that do not have it. */
const FALLBACK: Record<Skin, string> = {
  mosaic: 'Helvetica Neue, Helvetica, Arial, sans-serif',
  editorial: 'Georgia, Times New Roman, serif',
  instrument: 'Helvetica Neue, Helvetica, Arial, sans-serif',
  vanilla: 'Helvetica Neue, Helvetica, Arial, sans-serif',
};

/**
 * A draw.io `fontFamily` value from a CSS font stack: the first named family followed by plain
 * fallbacks. System aliases such as `-apple-system` mean nothing in a file opened elsewhere.
 */
export function labelFont(stack: string, skin: Skin): string {
  const first = stack
    .split(',')
    .map((f) => f.trim().replace(/^["']|["']$/g, ''))
    .find((f) => f && !f.startsWith('-') && !/^(system-ui|ui-\w+|BlinkMacSystemFont|sans-serif|serif|monospace)$/i.test(f));
  return first ? `${first}, ${FALLBACK[skin]}` : FALLBACK[skin];
}

interface Look {
  /** Corner radius in pixels. */
  radius: number;
  stroke: number;
  edge: number;
  size: number;
  head: Record<string, string>;
  route: Record<string, string>;
  default: string;
}

const LOOKS: Record<Skin, Look> = {
  mosaic: { radius: 10, stroke: 1.5, edge: 1.5, size: 13, head: { endArrow: 'block', endFill: '1', endSize: '6' }, route: { edgeStyle: 'orthogonalEdgeStyle', rounded: '1', arcSize: '16' }, default: 'tile' },
  editorial: { radius: 3, stroke: 1, edge: 1, size: 14, head: { endArrow: 'open', endFill: '0', endSize: '8' }, route: { edgeStyle: 'orthogonalEdgeStyle', rounded: '0' }, default: 'print' },
  instrument: { radius: 0, stroke: 1.5, edge: 1.5, size: 12, head: { endArrow: 'classicThin', endFill: '1', endSize: '7' }, route: { edgeStyle: 'orthogonalEdgeStyle', rounded: '0' }, default: 'blueprint' },
  vanilla: { radius: 8, stroke: 1.5, edge: 1.5, size: 13, head: { endArrow: 'block', endFill: '1', endSize: '6' }, route: { edgeStyle: 'orthogonalEdgeStyle', rounded: '1', arcSize: '16' }, default: 'tile' },
};

/**
 * Looks that make a diagram deliberate without tuning. The first one for each skin is the default
 * for new shapes. Each stores ordinary style keys, so a file drawn with a preset opens the same in
 * any draw.io editor that reads `light-dark()` colors.
 */
export function designPresets(skin: Skin, font: string): DesignPreset[] {
  const p = PALETTES[skin];
  const look = LOOKS[skin];
  const shape = (extra: Record<string, string>): Record<string, string> => ({
    rounded: look.radius ? '1' : '0', absoluteArcSize: '1', arcSize: String(look.radius * 2), whiteSpace: 'wrap', html: '1',
    strokeWidth: String(look.stroke), fontFamily: font, fontSize: String(look.size), fontColor: ld(TEXT), ...extra,
  });
  const edge = (color: [string, string], extra: Record<string, string> = {}): Record<string, string> => ({
    ...look.route, orthogonalLoop: '1', jettySize: 'auto', html: '1', strokeColor: ld(color), strokeWidth: String(look.edge), ...look.head,
    fontColor: ld(TEXT), fontFamily: font, fontSize: String(look.size - 1), labelBackgroundColor: 'default', ...extra,
  });
  const neutralFill = NEUTRALS[0].pair;
  const tile: DesignPreset = { id: 'tile', name: 'Tile', vertex: shape({ fillColor: ld(p[0].tint), strokeColor: ld(p[0].ink) }), edge: edge(LINE) };
  const outline: DesignPreset = { id: 'outline', name: 'Outline', vertex: shape({ fillColor: ld(neutralFill), strokeColor: ld(TEXT) }), edge: edge(TEXT) };
  const solid: DesignPreset = {
    id: 'solid', name: 'Solid',
    vertex: shape({ fillColor: ld(p[0].ink), strokeColor: 'none', fontColor: ld(['#ffffff', '#141414']), fontStyle: '1' }),
    edge: edge(p[0].ink, { strokeWidth: String(look.edge + 0.5) }),
  };
  const mono: DesignPreset = {
    id: 'mono', name: 'Mono',
    vertex: shape({ rounded: '0', fillColor: ld(NEUTRALS[1].pair), strokeColor: ld(NEUTRALS[4].pair), strokeWidth: '1', fontFamily: 'JetBrains Mono, Menlo, Courier New, monospace', fontSize: '12' }),
    edge: edge(NEUTRALS[4].pair, { strokeWidth: '1', rounded: '0', fontFamily: 'JetBrains Mono, Menlo, Courier New, monospace' }),
  };
  const sketch: DesignPreset = {
    id: 'sketch', name: 'Sketch',
    vertex: shape({ sketch: '1', curveFitting: '1', jiggle: '2', fillStyle: 'solid', fillColor: ld(p[3].tint), strokeColor: ld(TEXT), fontFamily: 'Comic Sans MS, Chalkboard SE, cursive', fontSize: '14' }),
    edge: edge(TEXT, { sketch: '1', curveFitting: '1', jiggle: '2', curved: '1', rounded: '0' }),
  };
  // Each skin leads with its own default look.
  const own: Record<Skin, DesignPreset> = {
    mosaic: tile,
    vanilla: tile,
    editorial: { id: 'print', name: 'Print', vertex: shape({ fillColor: ld(['#fffdf8', '#24221f']), strokeColor: ld(p[0].ink) }), edge: edge(p[0].ink) },
    instrument: {
      id: 'blueprint', name: 'Blueprint',
      vertex: shape({ fillColor: ld(p[1].tint), strokeColor: ld(p[1].ink) }),
      edge: edge(p[1].ink, { endArrow: 'classicThin', endSize: '7' }),
    },
  };
  const list = [own[skin], ...(skin === 'mosaic' || skin === 'vanilla' ? [] : [tile]), outline, solid, mono, sketch];
  return list.filter((x, i) => list.findIndex((y) => y.id === x.id) === i);
}

export function defaultPresetId(skin: Skin): string {
  return LOOKS[skin].default;
}

/** Ready-made shape styles for the inspector's quick row, one per palette hue. */
export function swatchStyles(skin: Skin): { name: string; patch: Record<string, string> }[] {
  return PALETTES[skin].slice(0, 6).map((s) => ({ name: s.name, patch: { fillColor: ld(s.tint), strokeColor: ld(s.ink), fontColor: ld(TEXT) } }));
}

/** Converts `rgb(...)` from computed styles to `#rrggbb`. Other values pass through. */
export function toHexColor(color: string): string {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(color);
  if (!m) return color;
  return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
}

/** The half of a `light-dark(a, b)` value for one scheme; a plain color is returned as it is. */
export function schemeColor(value: string | undefined, dark: boolean): string | undefined {
  if (!value) return value;
  const m = /^light-dark\(\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/.exec(value.trim());
  return m ? (dark ? m[2] : m[1]) : value;
}
