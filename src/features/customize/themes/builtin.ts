import type { SkinLayout } from '@/core/skin/layout';
import { BUILTIN_THEME_META, type ThemeMode } from '@/ui/themeCatalog';

/**
 * Built-in themes. The first three are CSS strings; the palette themes live in `palettes/*.css`. Each one overrides the token variables for both color
 * schemes. `--text-accent` is derived from the user's accent hue (`--accent-h`), with a fixed
 * saturation and lightness per scheme chosen so the link color keeps AA contrast for every hue.
 */
export interface BuiltinTheme {
  id: string;
  name: string;
  description: string;
  modes: ThemeMode[];
  layout?: Partial<SkinLayout>;
  fonts?: string[];
  /** Resolves to the stylesheet. Palette themes import their file on first use, so unused themes cost nothing at startup. */
  load: () => Promise<string>;
}

const PAPER = `/* Warm paper: cream surfaces, ink-brown text, serif note text. */
.theme-light {
  --bg-primary: #fbf6ec;
  --bg-secondary: #f3ecdc;
  --bg-tertiary: #e9e0cc;
  --bg-elevated: #fffaf0;
  --bg-hover: rgb(90 60 20 / 0.07);
  --bg-active: rgb(90 60 20 / 0.12);
  --border: #ddd2b9;
  --border-strong: #c7b998;
  --text-normal: #3a3128;
  --text-muted: #5f5546;
  --text-faint: #857a67;
  --text-accent: hsl(var(--accent-h) 60% 25%);
  --text-error: #a8321f;
  --text-success: #2f6b2f;
  --text-warning: #84540a;
  --code-bg: #efe6d2;
  --text-highlight: rgb(240 190 40 / 0.4);
  --chrome-bg: #efe7d6;
  --tile-border: #e3d8c0;
  --tab-active-bg: #e7dec9;
}
.theme-dark {
  --bg-primary: #211c16;
  --bg-secondary: #1a1612;
  --bg-tertiary: #2c261e;
  --bg-elevated: #2a241c;
  --bg-hover: rgb(255 230 190 / 0.07);
  --bg-active: rgb(255 230 190 / 0.12);
  --border: #3a3226;
  --border-strong: #4d4333;
  --text-normal: #e8dfcf;
  --text-muted: #b5a98f;
  --text-faint: #8a7f6a;
  --text-accent: hsl(var(--accent-h) 70% 76%);
  --text-error: #f08a76;
  --text-success: #8cc58a;
  --text-warning: #e3b45c;
  --code-bg: #2a241c;
  --text-highlight: rgb(240 190 40 / 0.28);
  --chrome-bg: #17130f;
  --tile-border: #2f2920;
  --tab-active-bg: #2c261e;
}
:root {
  --font-text: "Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Times New Roman", serif;
  --line-height-text: 1.7;
  --radius-m: 6px;
}
`;

const CONTRAST = `/* High contrast: pure black and white surfaces, strong borders, visible focus. */
.theme-light {
  --bg-primary: #ffffff;
  --bg-secondary: #f2f2f2;
  --bg-tertiary: #e4e4e4;
  --bg-elevated: #ffffff;
  --bg-hover: rgb(0 0 0 / 0.1);
  --bg-active: rgb(0 0 0 / 0.18);
  --border: #5c5c5c;
  --border-strong: #000000;
  --text-normal: #000000;
  --text-muted: #2e2e2e;
  --text-faint: #4d4d4d;
  --text-accent: hsl(var(--accent-h) 100% 21%);
  --text-error: #a60000;
  --text-success: #005c1f;
  --text-warning: #6e4100;
  --code-bg: #ececec;
  --text-highlight: rgb(255 214 0 / 0.65);
  --chrome-bg: #e9e9e9;
  --tile-border: #5c5c5c;
  --tab-active-bg: #d4d4d4;
  --color-red: #a60000;
  --color-orange: #8a3a00;
  --color-yellow: #6e5300;
  --color-green: #005c1f;
  --color-cyan: #00596b;
  --color-blue: #0a4cb0;
  --color-purple: #5b2ca0;
  --color-pink: #a3175f;
}
.theme-dark {
  --bg-primary: #000000;
  --bg-secondary: #0d0d0d;
  --bg-tertiary: #1a1a1a;
  --bg-elevated: #0d0d0d;
  --bg-hover: rgb(255 255 255 / 0.14);
  --bg-active: rgb(255 255 255 / 0.24);
  --border: #9a9a9a;
  --border-strong: #ffffff;
  --text-normal: #ffffff;
  --text-muted: #dcdcdc;
  --text-faint: #b3b3b3;
  --text-accent: hsl(var(--accent-h) 100% 78%);
  --text-error: #ff8a8a;
  --text-success: #6ee79a;
  --text-warning: #ffcf5c;
  --code-bg: #141414;
  --text-highlight: rgb(255 214 0 / 0.45);
  --chrome-bg: #0a0a0a;
  --tile-border: #9a9a9a;
  --tab-active-bg: #262626;
  --color-red: #ff8a8a;
  --color-orange: #ffa860;
  --color-yellow: #ffd35c;
  --color-green: #6ee79a;
  --color-cyan: #5ce1f0;
  --color-blue: #8ab8ff;
  --color-purple: #c3a8ff;
  --color-pink: #ff9ccd;
}
:focus-visible {
  outline: 2px solid var(--text-normal);
  outline-offset: 2px;
}
`;

const DUSK = `/* Soft dusk: muted indigo surfaces and low-glare text, with a lavender light variant. */
.theme-light {
  --bg-primary: #f6f4fa;
  --bg-secondary: #ece9f3;
  --bg-tertiary: #e0dcec;
  --bg-elevated: #fcfbfe;
  --bg-hover: rgb(60 40 120 / 0.07);
  --bg-active: rgb(60 40 120 / 0.12);
  --border: #d3cee3;
  --border-strong: #bab3d3;
  --text-normal: #2b2740;
  --text-muted: #55506e;
  --text-faint: #777290;
  --text-accent: hsl(var(--accent-h) 55% 27%);
  --text-error: #b03251;
  --text-success: #25704c;
  --text-warning: #86540f;
  --code-bg: #e9e5f2;
  --chrome-bg: #e6e2ef;
  --tile-border: #d6d1e6;
  --tab-active-bg: #dcd7ea;
}
.theme-dark {
  --bg-primary: #1d1b2c;
  --bg-secondary: #161524;
  --bg-tertiary: #272538;
  --bg-elevated: #252336;
  --bg-hover: rgb(200 190 255 / 0.07);
  --bg-active: rgb(200 190 255 / 0.12);
  --border: #343152;
  --border-strong: #46436a;
  --text-normal: #e3e0f2;
  --text-muted: #aaa6c6;
  --text-faint: #8a86ab;
  --text-accent: hsl(var(--accent-h) 75% 78%);
  --text-error: #f2889f;
  --text-success: #7fd1a8;
  --text-warning: #e6bb6a;
  --code-bg: #252336;
  --chrome-bg: #121120;
  --tile-border: #2d2a48;
  --tab-active-bg: #2a2840;
}
:root {
  --radius-s: 6px;
  --radius-m: 10px;
  --radius-l: 14px;
}
`;

const PALETTES: Record<string, () => Promise<{ default: string }>> = {
  flexoki: () => import('./palettes/flexoki.css?raw'),
  github: () => import('./palettes/github.css?raw'),
  'github-dark-dimmed': () => import('./palettes/github-dark-dimmed.css?raw'),
  'bearded-arc': () => import('./palettes/bearded-arc.css?raw'),
  'bearded-arc-eolstorm': () => import('./palettes/bearded-arc-eolstorm.css?raw'),
  'bearded-arc-blueberry': () => import('./palettes/bearded-arc-blueberry.css?raw'),
  'bearded-arc-eggplant': () => import('./palettes/bearded-arc-eggplant.css?raw'),
  'bearded-arc-reversed': () => import('./palettes/bearded-arc-reversed.css?raw'),
  catppuccin: () => import('./palettes/catppuccin.css?raw'),
  'catppuccin-frappe': () => import('./palettes/catppuccin-frappe.css?raw'),
  'catppuccin-macchiato': () => import('./palettes/catppuccin-macchiato.css?raw'),
  border: () => import('./palettes/border.css?raw'),
  // The skins' stylesheets are the copyable examples in docs/skins, so the two cannot drift apart.
  editorial: () => import('../../../../docs/skins/editorial/theme.css?raw'),
  instrument: () => import('../../../../docs/skins/instrument/theme.css?raw'),
  mosaic: () => import('../../../../docs/skins/mosaic/theme.css?raw'),
};

/** The skins' manifests as raw text, so the accent presets load with the theme list and cost nothing at startup. */
export const SKIN_MANIFESTS: Record<string, () => Promise<{ default: string }>> = {
  editorial: () => import('../../../../docs/skins/editorial/manifest.json?raw'),
  instrument: () => import('../../../../docs/skins/instrument/manifest.json?raw'),
  mosaic: () => import('../../../../docs/skins/mosaic/manifest.json?raw'),
};

const INLINE: Record<string, string> = { paper: PAPER, contrast: CONTRAST, dusk: DUSK };

export const BUILTIN_THEMES: BuiltinTheme[] = BUILTIN_THEME_META.map((m) => ({
  id: m.id,
  name: m.name,
  description: m.description,
  modes: m.modes,
  layout: m.layout,
  fonts: m.fonts,
  load: INLINE[m.id] !== undefined ? async () => INLINE[m.id] : async () => (await PALETTES[m.id]()).default,
}));
