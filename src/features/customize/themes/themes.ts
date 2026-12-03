import type { VaultFS } from '@/core/fs/VaultFS';
import { OBSIDIAN_DIR, THEMES_DIR, baseName, isSafeName, listEntries, readJsonOptional, readOptional, titleCase } from '../shared';
import { sanitizeCss } from '../cssSanitize';
import { bridgeFor } from './compat';
import { BUILTIN_THEMES } from './builtin';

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
  load(): Promise<string>;
}

export const SOURCE_LABEL: Record<ThemeSource, string> = {
  builtin: 'Built-in',
  vault: 'Vault theme',
  obsidian: 'From Obsidian config',
};

interface Manifest {
  name?: string;
  version?: string;
  author?: string;
}

function parseManifest(raw: unknown): Manifest {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  return { name: str(r.name), version: str(r.version), author: str(r.author) };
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
    out.push({ key, name, source, author: m.author, version: m.version, path, load: async () => (await readOptional(fs, path)) ?? '' });
  };
  for (const e of entries.filter((x) => x.stat.type === 'folder')) {
    const dir = baseName(e.path);
    if (!isSafeName(dir)) continue;
    const css = `${e.path}/theme.css`;
    if (!(await fs.stat(css).catch(() => null))) continue;
    const m = parseManifest(await readJsonOptional(fs, `${e.path}/manifest.json`));
    push(dir, css, m);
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
  const builtin: ThemeInfo[] = BUILTIN_THEMES.map((t) => ({
    key: `builtin:${t.id}`, name: t.name, source: 'builtin', description: t.description, load: async () => t.css,
  }));
  const [vault, obsidian] = await Promise.all([
    scanFolder(fs, THEMES_DIR, 'vault', true),
    scanFolder(fs, `${OBSIDIAN_DIR}/themes`, 'obsidian', false),
  ]);
  return [...builtin, ...vault, ...obsidian];
}

/** Display name for a stored theme key, also when the theme is missing. */
export function themeLabel(key: string, themes: ThemeInfo[]): string {
  if (!key) return 'Default';
  return themes.find((t) => t.key === key)?.name ?? titleCase(key.replace(/^[a-z]+:/, ''));
}

/**
 * Final CSS for a theme or snippet: external references removed through the CSS parser, and the
 * bridge for Obsidian-style variables appended to the sanitized text. `refused` is true when the
 * runtime cannot sanitize, and nothing may then be applied.
 */
export function prepareCss(raw: string): { css: string; removed: string[]; refused: boolean } {
  const clean = sanitizeCss(raw);
  if (!clean) return { css: '', removed: [], refused: true };
  return { css: clean.css + bridgeFor(clean.css), removed: clean.removed, refused: false };
}
