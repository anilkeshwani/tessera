import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { discoverThemes, forcedModeOf, MANIFEST_MAX_BYTES, parseManifest, parseManifestText, THEME_CSS_MAX_BYTES } from '@/features/customize/themes/themes';

describe('theme manifest', () => {
  it('reads the tessera block through closed lists', () => {
    const m = parseManifest({
      name: 'Skin', version: '1.0.0', author: 'Ada',
      tessera: { layout: { margin: 'notes', ribbon: 'gone', extra: 'on' }, fonts: ['newsreader', 'Comic Sans', 'Newsreader', 'JetBrains Mono'], modes: ['dark', 'sepia'] },
    });
    expect(m).toEqual({ name: 'Skin', version: '1.0.0', author: 'Ada', layout: { margin: 'notes' }, fonts: ['Newsreader', 'JetBrains Mono'], modes: ['dark'] });
  });

  it('returns canonical strings, never the manifest\'s own', () => {
    const m = parseManifest({ tessera: { fonts: ['  JETBRAINS MONO '], modes: ['light'] } });
    expect(m.fonts).toEqual(['JetBrains Mono']);
    expect(m.modes).toEqual(['light']);
  });

  it('survives malformed input', () => {
    for (const raw of [null, 1, 'x', [], [{ tessera: {} }], { tessera: 'on' }, { tessera: [] }, { tessera: { layout: [], fonts: 'Newsreader', modes: 'dark' } }]) {
      const m = parseManifest(raw);
      expect(m.layout).toBeUndefined();
      expect(m.fonts).toBeUndefined();
      expect(m.modes).toBeUndefined();
    }
    expect(parseManifest({ name: 42, version: {}, author: ['x'] })).toEqual({ name: undefined, version: undefined, author: undefined });
  });

  it('drops prototype keys and caps the size', () => {
    const text = '{"__proto__": {"polluted": true}, "tessera": {"constructor": 1, "layout": {"__proto__": {"margin": "notes"}, "recede": "on"}}}';
    const m = parseManifest(parseManifestText(text));
    expect(m.layout).toEqual({ recede: 'on' });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(parseManifestText(' '.repeat(MANIFEST_MAX_BYTES + 1) + '{}')).toBeUndefined();
    expect(parseManifestText('{nope')).toBeUndefined();
  });

  it('truncates long display strings', () => {
    expect(parseManifest({ name: 'x'.repeat(5000) }).name).toHaveLength(200);
  });

  it('ignores the tessera block when asked to', () => {
    expect(parseManifest({ name: 'N', tessera: { layout: { margin: 'notes' } } }, { tessera: false })).toEqual({ name: 'N', version: undefined, author: undefined });
  });

  it('gives vault themes their layout and Obsidian config themes none', async () => {
    const manifest = JSON.stringify({ name: 'S', tessera: { layout: { margin: 'notes' }, modes: ['dark'], fonts: ['Newsreader'] } });
    const fs = new MemoryFS('v', {
      '.tessera/themes/Skin/theme.css': '.theme-dark{--bg-primary:#111}',
      '.tessera/themes/Skin/manifest.json': manifest,
      '.obsidian/themes/Imported/theme.css': '.theme-dark{--background-primary:#111}',
      '.obsidian/themes/Imported/manifest.json': manifest,
    });
    const themes = await discoverThemes(fs);
    const skin = themes.find((t) => t.key === 'Skin')!;
    expect(skin).toMatchObject({ layout: { margin: 'notes' }, modes: ['dark'], fonts: ['Newsreader'] });
    expect(forcedModeOf(skin)).toBe('dark');
    const imported = themes.find((t) => t.key === 'obsidian:Imported')!;
    expect(imported.layout).toBeUndefined();
    expect(imported.modes).toBeUndefined();
    expect(forcedModeOf(imported)).toBeNull();
  });

  it('skips an oversized manifest and stylesheet without reading them', async () => {
    const big = JSON.stringify({ name: 'Big', tessera: { layout: { margin: 'notes' } }, pad: 'x'.repeat(MANIFEST_MAX_BYTES) });
    const fs = new MemoryFS('v', {
      '.tessera/themes/Big/theme.css': '.theme-dark{--bg-primary:#111}',
      '.tessera/themes/Big/manifest.json': big,
      '.tessera/themes/Huge/theme.css': `.theme-dark{--bg-primary:#111}/*${'x'.repeat(THEME_CSS_MAX_BYTES)}*/`,
    });
    let reads = 0;
    const readText = fs.readText.bind(fs);
    fs.readText = async (p: string) => (reads++, readText(p));
    const themes = await discoverThemes(fs);
    expect(themes.find((t) => t.key === 'Big')!.layout).toBeUndefined();
    expect(reads).toBe(0);
    expect(await themes.find((t) => t.key === 'Huge')!.load()).toBe('');
    expect(reads).toBe(0);
    expect(await themes.find((t) => t.key === 'Big')!.load()).toContain('#111');
  });
});

