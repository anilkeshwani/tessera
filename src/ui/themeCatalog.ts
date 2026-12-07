/**
 * Metadata of the built-in themes, kept apart from their stylesheets so the appearance code can
 * read which color scheme a theme needs without loading any CSS.
 */
import { parseLayout, type SkinLayout } from '@/core/skin/layout';
import { MOSAIC_ID, MOSAIC_CHROME } from '@/core/skin/mosaic';
import editorial from '../../docs/skins/editorial/manifest.json';
import instrument from '../../docs/skins/instrument/manifest.json';
import mosaic from '../../docs/skins/mosaic/manifest.json';

/** Layout and fonts of a skin, read from its example manifest in docs/skins. */
const skin = (m: { tessera: { layout: unknown; fonts?: string[] } }) => ({ layout: parseLayout(m.tessera.layout), fonts: m.tessera.fonts });

export type ThemeMode = 'light' | 'dark';

/** Four colors for the picker preview: window background, surface, text, accent. */
export type Swatch = [string, string, string, string];

export interface BuiltinThemeMeta {
  id: string;
  name: string;
  description: string;
  /** Color schemes the theme defines. A theme with one entry forces that scheme. */
  modes: ThemeMode[];
  swatch: Partial<Record<ThemeMode, Swatch>>;
  /** Bundled font families the theme asks for through its font variables. */
  fonts?: string[];
  /** Layout options the theme turns on. Only these built-ins and vault themes carry one. */
  layout?: Partial<SkinLayout>;
}

export const BUILTIN_THEME_META: BuiltinThemeMeta[] = [
  {
    id: MOSAIC_ID,
    name: 'Mosaic',
    description: 'Rounded tiles on grout with folder colors that follow notes into tabs, lists and the graph.',
    modes: ['light', 'dark'],
    swatch: { light: [MOSAIC_CHROME.light, '#fcfcfa', '#1b2325', '#2d4fa3'], dark: [MOSAIC_CHROME.dark, '#192023', '#e4e8e3', '#8ca6f0'] },
    ...skin(mosaic),
  },
  {
    id: 'paper',
    name: 'Warm paper',
    description: 'Cream surfaces, ink-brown text and a serif reading font.',
    modes: ['light', 'dark'],
    swatch: { light: ['#efe7d6', '#fbf6ec', '#3a3128', '#6c5ce7'], dark: ['#17130f', '#211c16', '#e8dfcf', '#6c5ce7'] },
  },
  {
    id: 'contrast',
    name: 'High contrast',
    description: 'Black and white surfaces with strong borders. Meets AAA text contrast.',
    modes: ['light', 'dark'],
    swatch: { light: ['#e9e9e9', '#ffffff', '#000000', '#6c5ce7'], dark: ['#0a0a0a', '#000000', '#ffffff', '#6c5ce7'] },
  },
  {
    id: 'dusk',
    name: 'Soft dusk',
    description: 'Muted indigo surfaces with low-glare text.',
    modes: ['light', 'dark'],
    swatch: { light: ['#e6e2ef', '#f6f4fa', '#2b2740', '#6c5ce7'], dark: ['#121120', '#1d1b2c', '#e3e0f2', '#6c5ce7'] },
  },
  {
    id: 'flexoki',
    name: 'Flexoki',
    description: 'Warm paper and ink palette by Steph Ango. Light and dark.',
    modes: ['light', 'dark'],
    swatch: { light: ['#F2F0E5', '#FFFCF0', '#100F0F', '#205EA6'], dark: ['#1C1B1A', '#100F0F', '#CECDC3', '#4385BE'] },
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'GitHub Primer colors, light and dark.',
    modes: ['light', 'dark'],
    swatch: { light: ['#f6f8fa', '#ffffff', '#1f2328', '#0969da'], dark: ['#010409', '#0d1117', '#f0f6fc', '#1f6feb'] },
  },
  {
    id: 'github-dark-dimmed',
    name: 'GitHub Dark Dimmed',
    description: 'GitHub Primer dark dimmed. Always dark.',
    modes: ['dark'],
    swatch: { dark: ['#151b23', '#212830', '#d1d7e0', '#316dca'] },
  },
  {
    id: 'bearded-arc',
    name: 'Bearded Arc',
    description: 'Blue-gray Arc palette from Bearded Theme by BeardedBear (GPL-3.0). Always dark.',
    modes: ['dark'],
    swatch: { dark: ['#11161f', '#1c2433', '#d0d7e4', '#69C3FF'] },
  },
  {
    id: 'bearded-arc-eolstorm',
    name: 'Bearded Arc Eolstorm',
    description: 'Bearded Theme Arc by BeardedBear (GPL-3.0), with a lighter slate base. Always dark.',
    modes: ['dark'],
    swatch: { dark: ['#161c25', '#222A38', '#d8dde7', '#69C3FF'] },
  },
  {
    id: 'bearded-arc-blueberry',
    name: 'Bearded Arc Blueberry',
    description: 'Bearded Theme Arc by BeardedBear (GPL-3.0), with a deep blue base. Always dark.',
    modes: ['dark'],
    swatch: { dark: ['#07080e', '#111422', '#bcc1dc', '#69C3FF'] },
  },
  {
    id: 'bearded-arc-eggplant',
    name: 'Bearded Arc Eggplant',
    description: 'Bearded Theme Arc by BeardedBear (GPL-3.0), with a deep violet base. Always dark.',
    modes: ['dark'],
    swatch: { dark: ['#0a080e', '#181421', '#c8c1d9', '#69C3FF'] },
  },
  {
    id: 'bearded-arc-reversed',
    name: 'Bearded Arc Reversed',
    description: 'Bearded Theme Arc by BeardedBear (GPL-3.0), with a darker editor and lighter sidebars. Always dark.',
    modes: ['dark'],
    swatch: { dark: ['#0b0e14', '#121721', '#c5cdde', '#69C3FF'] },
  },
  {
    id: 'catppuccin',
    name: 'Catppuccin',
    description: 'Latte in light mode, Mocha in dark mode.',
    modes: ['light', 'dark'],
    swatch: { light: ['#dce0e8', '#eff1f5', '#4c4f69', '#8839ef'], dark: ['#11111b', '#1e1e2e', '#cdd6f4', '#cba6f7'] },
  },
  {
    id: 'catppuccin-frappe',
    name: 'Catppuccin Frappé',
    description: 'The Frappé flavor. Always dark.',
    modes: ['dark'],
    swatch: { dark: ['#232634', '#303446', '#c6d0f5', '#ca9ee6'] },
  },
  {
    id: 'catppuccin-macchiato',
    name: 'Catppuccin Macchiato',
    description: 'The Macchiato flavor. Always dark.',
    modes: ['dark'],
    swatch: { dark: ['#181926', '#24273a', '#cad3f5', '#c6a0f6'] },
  },
  {
    id: 'border',
    name: 'Border',
    description: 'Rounded cards with visible borders on a soft background. Uses the Inter font.',
    modes: ['light', 'dark'],
    swatch: { light: ['#e8edf9', '#ffffff', '#1f2330', '#4f5fe0'], dark: ['#11131a', '#1a1d27', '#e4e7f2', '#7c8cf8'] },
    fonts: ['Inter'],
  },
  {
    id: 'editorial',
    name: 'Editorial',
    description: 'One sheet of warm paper set in Newsreader, with margin notes and a book-index palette.',
    modes: ['light', 'dark'],
    swatch: { light: ['#fcfcfa', '#fcfcfa', '#1e1d1b', '#2a3ca6'], dark: ['#1a1b1f', '#1a1b1f', '#ebe8e1', '#a3b0ff'] },
    ...skin(editorial),
  },
  {
    id: 'instrument',
    name: 'Instrument',
    description: 'Flat panels, hairlines and an amber signal, with a live readout band and key legends.',
    modes: ['light', 'dark'],
    swatch: { light: ['#e4e5e7', '#fcfcfb', '#17181b', '#ffb000'], dark: ['#101113', '#1b1c1f', '#ececea', '#ffb81f'] },
    ...skin(instrument),
  },
];

const byId = new Map(BUILTIN_THEME_META.map((m) => [m.id, m]));

export function builtinThemeMeta(id: string): BuiltinThemeMeta | undefined {
  return byId.get(id);
}

/** The scheme a stored theme name forces, or `null` when the theme follows the base color scheme setting. */
export function forcedMode(themeName: string): ThemeMode | null {
  if (!themeName.startsWith('builtin:')) return null;
  const modes = byId.get(themeName.slice('builtin:'.length))?.modes;
  return modes && modes.length === 1 ? modes[0] : null;
}
