import type { VaultFS } from '@/core/fs/VaultFS';
import { parseLayout, type SkinLayout } from '@/core/skin/layout';
import { VANILLA_NAME } from '@/core/skin/mosaic';
import { BUNDLED_FONTS } from '@/ui/fonts';
import type { ThemeMode } from '@/ui/themeCatalog';
import { OBSIDIAN_DIR, THEMES_DIR, baseName, isSafeName, listEntries, readOptional, titleCase } from '../shared';
import { BUILTIN_THEMES, SKIN_MANIFESTS } from './builtin';

export { prepareCss } from './css';

export type ThemeSource = 'builtin' | 'vault' | 'obsidian';

export interface ThemeInfo {
  /** Value stored in `settings.appearance.themeName`: "builtin:paper", "My theme" or "obsidian:Name". */
  key: string;
  name: string;
  source: ThemeSource;
  author?: string;
  version?: string;
  description?: string;
  /** Vault path of the stylesheet, when it comes from a file. */
  path?: string;
  /** Color schemes the theme defines. One entry forces that scheme; missing means both. */
  modes?: ThemeMode[];
  /** The theme's layout options. Never set for themes from the Obsidian config folder. */
  layout?: Partial<SkinLayout>;
  /** Bundled families the theme uses, as spelled in `BUNDLED_FONTS`. */
  fonts?: string[];
  /** Named accents the Appearance tab offers while this theme is active. */
  accents?: AccentPreset[];
  accentLabel?: string;
  load(): Promise<string>;
}

export const SOURCE_LABEL: Record<ThemeSource, string> = {
  builtin: 'Built-in',
  vault: 'Vault theme',
  obsidian: 'From Obsidian config',
};

/** A named accent a theme offers in the Appearance tab. `color` is a lowercase `#rrggbb`. */
export interface AccentPreset {
  name: string;
  color: string;
}

export interface Manifest {
  name?: string;
  version?: string;
  author?: string;
  layout?: Partial<SkinLayout>;
  fonts?: string[];
  modes?: ThemeMode[];
  /** Named accent presets, at most `MAX_ACCENTS`. */
  accents?: AccentPreset[];
  /** What the theme calls the accent row ("Signal color"), at most `MAX_ACCENT_LABEL` characters. */
  accentLabel?: string;
}

export const MAX_ACCENTS = 12;
export const MAX_ACCENT_NAME = 24;
export const MAX_ACCENT_LABEL = 24;

/** A manifest is a few hundred bytes; anything far larger is not a theme manifest. */
export const MANIFEST_MAX_BYTES = 64 * 1024;

/** Theme stylesheets are tens of kilobytes; a larger file is refused before it is read. */
export const THEME_CSS_MAX_BYTES = 4 * 1024 * 1024;

/** Reads a text file only when its size is known and within `max` bytes. */
async function readCapped(fs: VaultFS, path: string, max: number): Promise<string | null> {
  const st = await fs.stat(path).catch(() => null);
  if (!st || st.type !== 'file' || !(st.size <= max)) return null;
  const text = await readOptional(fs, path);
  return text !== null && text.length <= max ? text : null;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MODES: readonly ThemeMode[] = ['light', 'dark'];

/** JSON text from an untrusted file: size capped, prototype keys dropped. Undefined when unusable. */
export function parseManifestText(text: string): unknown {
  if (text.length > MANIFEST_MAX_BYTES) return undefined;
  try {
    return JSON.parse(text, (k, v) => (FORBIDDEN_KEYS.has(k) ? undefined : v));
  } catch {
    return undefined;
  }
}

const own = (o: object, k: string): unknown => (Object.prototype.hasOwnProperty.call(o, k) ? (o as Record<string, unknown>)[k] : undefined);

/** Display text for a label: control characters and angle brackets removed, whitespace collapsed, capped. */
function label(v: unknown, max: number): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, max).trim() : undefined;
}

/** Accent presets from untrusted JSON. Each entry keeps only a plain name and a six-digit hex color; other keys and bad entries are dropped. */
export function parseAccents(raw: unknown): AccentPreset[] {
  if (!Array.isArray(raw)) return [];
  const out: AccentPreset[] = [];
  for (const item of raw.slice(0, MAX_ACCENTS * 2)) {
    if (out.length >= MAX_ACCENTS) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const name = label(own(item, 'name'), MAX_ACCENT_NAME);
    const color = own(item, 'color');
    if (!name || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color.trim())) continue;
    const hex = color.trim().toLowerCase();
    if (out.some((a) => a.color === hex || a.name.toLowerCase() === name.toLowerCase())) continue;
    out.push({ name, color: hex });
  }
  return out;
}

/**
 * Reads a theme manifest. Everything that leaves this function is either a trimmed display string
 * (rendered as text only) or a value taken from a closed list, so a vault theme cannot inject
 * attribute values, CSS or import specifiers through its manifest.
 */
export function parseManifest(raw: unknown, opts: { tessera?: boolean } = {}): Manifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
  const out: Manifest = { name: str(own(raw, 'name')), version: str(own(raw, 'version')), author: str(own(raw, 'author')) };
  const t = opts.tessera === false ? undefined : own(raw, 'tessera');
  if (!t || typeof t !== 'object' || Array.isArray(t)) return out;
  const layout = parseLayout(own(t, 'layout'));
  if (Object.keys(layout).length) out.layout = layout;
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 16).filter((x): x is string => typeof x === 'string') : []);
  const fonts: string[] = [];
  for (const name of list(own(t, 'fonts'))) {
    const family = BUNDLED_FONTS.find((f) => f.family.toLowerCase() === name.trim().toLowerCase())?.family;
    if (family && !fonts.includes(family)) fonts.push(family);
  }
  if (fonts.length) out.fonts = fonts;
  const named = list(own(t, 'modes'));
  const modes = MODES.filter((m) => named.includes(m));
  if (modes.length) out.modes = modes;
  const accents = parseAccents(own(t, 'accents'));
  if (accents.length) out.accents = accents;
  const accentLabel = label(own(t, 'accentLabel'), MAX_ACCENT_LABEL);
  if (accentLabel) out.accentLabel = accentLabel;
  return out;
}

async function readManifest(fs: VaultFS, path: string, tessera: boolean): Promise<Manifest> {
  const text = await readCapped(fs, path, MANIFEST_MAX_BYTES);
  return text === null ? {} : parseManifest(parseManifestText(text), { tessera });
}

async function scanFolder(fs: VaultFS, folder: string, source: Exclude<ThemeSource, 'builtin'>, allowFlat: boolean): Promise<ThemeInfo[]> {
  const out: ThemeInfo[] = [];
  const seen = new Set<string>();
  const entries = await listEntries(fs, folder);
  const prefix = source === 'obsidian' ? 'obsidian:' : '';
  const push = (name: string, path: string, m: Manifest) => {
    const key = prefix + name;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      key, name: m.name ?? name, source, author: m.author, version: m.version, path, modes: m.modes, layout: m.layout, fonts: m.fonts, accents: m.accents, accentLabel: m.accentLabel,
      load: async () => {
        const css = await readCapped(fs, path, THEME_CSS_MAX_BYTES);
        if (css === null && (await fs.stat(path).catch(() => null))) console.warn(`theme "${name}" is larger than ${THEME_CSS_MAX_BYTES} bytes and was not applied`);
        return css ?? '';
      },
    });
  };
  for (const e of entries.filter((x) => x.stat.type === 'folder')) {
    const dir = baseName(e.path);
    if (!isSafeName(dir)) continue;
    const css = `${e.path}/theme.css`;
    if (!(await fs.stat(css).catch(() => null))) continue;
    // Themes from the Obsidian config are Obsidian's: only Tessera's own folder may carry a layout.
    push(dir, css, await readManifest(fs, `${e.path}/manifest.json`, source === 'vault'));
  }
  if (allowFlat) {
    for (const e of entries.filter((x) => x.stat.type === 'file' && x.path.toLowerCase().endsWith('.css'))) {
      const file = baseName(e.path);
      const name = file.slice(0, -4);
      if (isSafeName(name)) push(name, e.path, {});
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Built-in themes, then vault themes, then read-only themes from the Obsidian config folder. */
export async function discoverThemes(fs: VaultFS): Promise<ThemeInfo[]> {
  const presentation = new Map<string, Manifest>();
  await Promise.all(
    Object.entries(SKIN_MANIFESTS).map(async ([id, load]) => {
      try {
        presentation.set(id, parseManifest(parseManifestText((await load()).default)));
      } catch (err) {
        console.warn(`manifest of built-in theme "${id}" could not be read`, err);
      }
    }),
  );
  const builtin: ThemeInfo[] = BUILTIN_THEMES.map((t) => ({
    key: `builtin:${t.id}`, name: t.name, source: 'builtin', description: t.description, modes: t.modes, layout: t.layout, fonts: t.fonts,
    accents: presentation.get(t.id)?.accents, accentLabel: presentation.get(t.id)?.accentLabel, load: t.load,
  }));
  const [vault, obsidian] = await Promise.all([
    scanFolder(fs, THEMES_DIR, 'vault', true),
    scanFolder(fs, `${OBSIDIAN_DIR}/themes`, 'obsidian', false),
  ]);
  return [...builtin, ...vault, ...obsidian];
}

/** Display name for a stored theme key, also when the theme is missing. */
export function themeLabel(key: string, themes: ThemeInfo[]): string {
  if (!key) return VANILLA_NAME;
  return themes.find((t) => t.key === key)?.name ?? titleCase(key.replace(/^[a-z]+:/, ''));
}

/** The scheme a theme forces, or null when it follows the base color scheme setting. */
export function forcedModeOf(info: Pick<ThemeInfo, 'modes'> | undefined): ThemeMode | null {
  return info?.modes?.length === 1 ? info.modes[0] : null;
}
