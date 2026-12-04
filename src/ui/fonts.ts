/**
 * Bundled fonts (SIL Open Font License 1.1, files in `src/assets/fonts/`). Each family has its own
 * stylesheet of `@font-face` rules that loads on first use, and the browser fetches a font file only
 * when text in that family is rendered. Nothing is requested from the network.
 */
export type FontRole = 'interface' | 'text' | 'mono';

export interface BundledFont {
  family: string;
  roles: FontRole[];
  /** True for monospace fonts that ship programming ligatures. */
  ligatures?: boolean;
  load: () => Promise<unknown>;
}

export const BUNDLED_FONTS: BundledFont[] = [
  { family: 'Inter', roles: ['interface', 'text'], load: () => import('@/styles/fonts/inter.css') },
  { family: 'Source Serif 4', roles: ['text'], load: () => import('@/styles/fonts/source-serif-4.css') },
  { family: 'Fira Code', roles: ['mono'], ligatures: true, load: () => import('@/styles/fonts/fira-code.css') },
  { family: 'JetBrains Mono', roles: ['mono'], ligatures: true, load: () => import('@/styles/fonts/jetbrains-mono.css') },
  { family: 'Newsreader', roles: ['text', 'interface'], load: () => import('@/styles/fonts/newsreader.css') },
  { family: 'Instrument Sans', roles: ['interface', 'text'], load: () => import('@/styles/fonts/instrument-sans.css') },
  { family: 'Figtree', roles: ['interface', 'text'], load: () => import('@/styles/fonts/figtree.css') },
  { family: 'Bricolage Grotesque', roles: ['interface', 'text'], load: () => import('@/styles/fonts/bricolage-grotesque.css') },
  { family: 'Commit Mono', roles: ['mono'], load: () => import('@/styles/fonts/commit-mono.css') },
];

const loaded = new Map<string, Promise<unknown>>();

/** The first family of a CSS font-family list, without quotes. */
export function firstFamily(list: string): string {
  const first = list.split(',')[0]?.trim() ?? '';
  return first.replace(/^["']|["']$/g, '');
}

export function bundledFont(list: string): BundledFont | undefined {
  const name = firstFamily(list).toLowerCase();
  return BUNDLED_FONTS.find((f) => f.family.toLowerCase() === name);
}

/** Loads the stylesheet for a bundled family. Other names resolve at once. */
export function loadBundledFont(list: string): Promise<unknown> {
  const font = bundledFont(list);
  if (!font) return Promise.resolve();
  let p = loaded.get(font.family);
  if (!p) {
    p = font.load().catch((err) => {
      loaded.delete(font.family);
      console.warn(`font "${font.family}" could not be loaded`, err);
    });
    loaded.set(font.family, p);
  }
  return p;
}

/** A value for `font-family` from the stored setting: quotes a bare family name that has spaces. */
export function fontStack(value: string, fallback: string): string {
  const v = value.trim();
  const named = /^[A-Za-z0-9 _-]+$/.test(v) && /\s/.test(v);
  return `${named ? `"${v}"` : v}, ${fallback}`;
}
