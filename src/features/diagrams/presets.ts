/**
 * Curated colors and the default look of new shapes. Diagram files store literal colors, so each
 * skin's palette is a fixed set of light-scheme colors; the engine derives the dark variant when
 * the app is dark, the same way it adapts colors drawn in any other editor.
 */

export type Skin = 'mosaic' | 'editorial' | 'instrument' | 'vanilla';

export interface Swatch {
  name: string;
  /** Strong color, for strokes, text and connectors. */
  ink: string;
  /** Light tint of the same hue, for fills. */
  tint: string;
}

const MOSAIC: Swatch[] = [
  { name: 'Cobalt', ink: '#2f55b4', tint: '#e3e9f7' },
  { name: 'Celadon', ink: '#4f8a6d', tint: '#e3efe8' },
  { name: 'Verdigris', ink: '#1c7e79', tint: '#dcefed' },
  { name: 'Ochre', ink: '#a26f12', tint: '#f6ecd6' },
  { name: 'Oxblood', ink: '#a2393f', tint: '#f6e2e2' },
  { name: 'Aubergine', ink: '#6f4c8f', tint: '#ece4f3' },
  { name: 'Slate', ink: '#56677a', tint: '#e6eaef' },
  { name: 'Rose', ink: '#b0506f', tint: '#f6e3ea' },
  { name: 'Sienna', ink: '#a85a25', tint: '#f6e6da' },
];

const EDITORIAL: Swatch[] = [
  { name: 'Ink', ink: '#1f1d1a', tint: '#efece6' },
  { name: 'Vermilion', ink: '#b8412c', tint: '#f6e3dd' },
  { name: 'Prussian', ink: '#26476b', tint: '#e2e8ef' },
  { name: 'Moss', ink: '#566b34', tint: '#e9eddf' },
  { name: 'Umber', ink: '#7a5634', tint: '#f0e8de' },
  { name: 'Plum', ink: '#6a3d5c', tint: '#efe4eb' },
  { name: 'Teal', ink: '#2f6b68', tint: '#e0ecea' },
  { name: 'Gold', ink: '#9c7a1c', tint: '#f4edd7' },
  { name: 'Stone', ink: '#6b665d', tint: '#ecebe7' },
];

const INSTRUMENT: Swatch[] = [
  { name: 'Signal', ink: '#c27a00', tint: '#fbefd9' },
  { name: 'Graphite', ink: '#2b2f33', tint: '#e9ebec' },
  { name: 'Cyan', ink: '#0d7d96', tint: '#dcf0f4' },
  { name: 'Lime', ink: '#5d8a10', tint: '#e8f1d9' },
  { name: 'Red', ink: '#c23b2e', tint: '#f9e2df' },
  { name: 'Violet', ink: '#5b4bc4', tint: '#e8e5f8' },
  { name: 'Blue', ink: '#2463c7', tint: '#e0e9f8' },
  { name: 'Magenta', ink: '#b03a8c', tint: '#f6e0ef' },
  { name: 'Steel', ink: '#5e6b78', tint: '#e7eaed' },
];

const VANILLA: Swatch[] = [
  { name: 'Blue', ink: '#2f6fd6', tint: '#e2ecfb' },
  { name: 'Green', ink: '#2f8a55', tint: '#e0f1e6' },
  { name: 'Yellow', ink: '#b38a00', tint: '#fbf2d2' },
  { name: 'Orange', ink: '#c9671a', tint: '#fbe9da' },
  { name: 'Red', ink: '#c9403a', tint: '#f9e2e0' },
  { name: 'Purple', ink: '#7b4fc4', tint: '#eee6f9' },
  { name: 'Pink', ink: '#c2477f', tint: '#f9e2ec' },
  { name: 'Teal', ink: '#1f8282', tint: '#dcefee' },
  { name: 'Gray', ink: '#5f6670', tint: '#eceef1' },
];

export const PALETTES: Record<Skin, Swatch[]> = { mosaic: MOSAIC, editorial: EDITORIAL, instrument: INSTRUMENT, vanilla: VANILLA };

/** Neutrals every palette offers beside its hues. */
export const NEUTRALS = ['#ffffff', '#f4f4f2', '#d9d9d6', '#9a9a96', '#5c5c58', '#1f1f1d'];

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

const FONT: Record<Skin, string> = {
  mosaic: 'Helvetica',
  editorial: 'Georgia',
  instrument: 'Courier New',
  vanilla: 'Helvetica',
};

/**
 * Looks that make a new diagram tidy without tuning. Each stores ordinary style keys, so a file
 * drawn with a preset opens the same in any draw.io editor.
 */
export function designPresets(skin: Skin): DesignPreset[] {
  const p = PALETTES[skin];
  const font = FONT[skin];
  const edge = (color: string, extra: Record<string, string> = {}): Record<string, string> => ({
    edgeStyle: 'orthogonalEdgeStyle', rounded: '1', orthogonalLoop: '1', jettySize: 'auto', html: '1',
    strokeColor: color, strokeWidth: '1.5', endArrow: 'block', endFill: '1', endSize: '6', fontColor: color, fontFamily: font, ...extra,
  });
  return [
    {
      id: 'soft',
      name: 'Soft',
      vertex: { rounded: '1', arcSize: '14', whiteSpace: 'wrap', html: '1', fillColor: p[0].tint, strokeColor: p[0].ink, strokeWidth: '1.5', fontColor: '#1f1f1d', fontFamily: font, fontSize: '13' },
      edge: edge('#5c5c58'),
    },
    {
      id: 'outline',
      name: 'Outline',
      vertex: { rounded: '1', arcSize: '10', whiteSpace: 'wrap', html: '1', fillColor: '#ffffff', strokeColor: '#1f1f1d', strokeWidth: '1.5', fontColor: '#1f1f1d', fontFamily: font, fontSize: '13' },
      edge: edge('#1f1f1d'),
    },
    {
      id: 'bold',
      name: 'Bold',
      vertex: { rounded: '1', arcSize: '18', whiteSpace: 'wrap', html: '1', fillColor: p[0].ink, strokeColor: 'none', fontColor: '#ffffff', fontStyle: '1', fontFamily: font, fontSize: '13' },
      edge: edge(p[0].ink, { strokeWidth: '2' }),
    },
    {
      id: 'sketch',
      name: 'Sketch',
      vertex: { rounded: '1', whiteSpace: 'wrap', html: '1', sketch: '1', curveFitting: '1', jiggle: '2', fillColor: p[3].tint, strokeColor: '#1f1f1d', fillStyle: 'solid', fontFamily: 'Comic Sans MS', fontSize: '14' },
      edge: edge('#1f1f1d', { sketch: '1', curveFitting: '1', jiggle: '2', edgeStyle: 'none', curved: '1' }),
    },
    {
      id: 'mono',
      name: 'Mono',
      vertex: { rounded: '0', whiteSpace: 'wrap', html: '1', fillColor: '#f4f4f2', strokeColor: '#5c5c58', strokeWidth: '1', fontColor: '#1f1f1d', fontFamily: 'Courier New', fontSize: '12' },
      edge: edge('#5c5c58', { strokeWidth: '1', rounded: '0' }),
    },
  ];
}

/** Ready-made shape styles for the inspector's quick row, one per palette hue. */
export function swatchStyles(skin: Skin): { name: string; patch: Record<string, string> }[] {
  return PALETTES[skin].slice(0, 6).map((s) => ({ name: s.name, patch: { fillColor: s.tint, strokeColor: s.ink, fontColor: '#1f1f1d' } }));
}

/** Converts `rgb(...)` from computed styles to `#rrggbb`. Other values pass through. */
export function toHex(color: string): string {
  const m = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(color);
  if (!m) return color;
  return '#' + [m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
}
