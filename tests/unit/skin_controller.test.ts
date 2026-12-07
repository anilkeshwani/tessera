// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRoot } from 'solid-js';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { applyLayout, defaultLayout } from '@/core/skin/layout';
import { LAYOUT_LAST_KEY } from '@/core/skin/bootCache';

const installs = vi.hoisted(() => ({ ensure: 0 }));
vi.mock('@/features/skin', () => ({
  ensureSkinModules: () => void installs.ensure++,
  disposeSkinModules: async () => {},
}));

const { createThemeController } = await import('@/features/customize/themes/controller');

const SKIN_MANIFEST = JSON.stringify({ name: 'Skin', tessera: { layout: { margin: 'notes', recede: 'on' }, modes: ['dark'] } });

function makeApp(files: Record<string, string> = {}) {
  const fs = new MemoryFS('Notebook', {
    '.tessera/themes/Skin/theme.css': '.theme-dark { --bg-primary: #101010; }',
    '.tessera/themes/Skin/manifest.json': SKIN_MANIFEST,
    '.obsidian/themes/Imported/theme.css': '.theme-dark { --background-primary: #202020; }',
    '.obsidian/themes/Imported/manifest.json': SKIN_MANIFEST,
    ...files,
  });
  const settings = new SettingsStore(fs);
  const commands: string[] = [];
  const app = {
    fs,
    settings,
    vault: { name: 'Notebook' },
    ui: { notice: () => {} },
    commands: { register: (c: { id: string }) => (commands.push(c.id), () => {}) },
  } as unknown as App;
  return { app, settings, commands };
}

const attr = (name: string) => document.documentElement.getAttribute(`data-layout-${name}`);
const settle = () => new Promise((r) => setTimeout(r, 20));

async function withController(files: Record<string, string> = {}) {
  const { app, settings, commands } = makeApp(files);
  await settings.load();
  const theme = document.createElement('style');
  let dispose!: () => void;
  const c = createRoot((d) => {
    dispose = d;
    return createThemeController(app, { theme });
  });
  await c.reload();
  return { app, settings, commands, theme, c, done: () => (c.dispose(), dispose()) };
}

afterEach(() => {
  applyLayout(defaultLayout());
  localStorage.clear();
});

describe('theme controller layout', () => {
  it('applies a built-in theme without waiting for vault theme discovery', async () => {
    const { app, settings } = makeApp();
    settings.set('appearance', 'themeName', 'builtin:editorial');
    let release!: (entries: []) => void;
    const scan = vi.spyOn(app.fs, 'list').mockReturnValue(new Promise<[]>((resolve) => { release = resolve; }));
    const theme = document.head.appendChild(document.createElement('style'));
    let dispose!: () => void;
    const controller = createRoot((d) => { dispose = d; return createThemeController(app, { theme }); });
    try {
      await controller.ready;
      expect(theme.textContent).toContain('Newsreader');
      expect(attr('search-results')).toBe('concordance');
      expect(controller.themes()).toEqual([]);
    } finally {
      release([]);
      scan.mockRestore();
      controller.dispose();
      dispose();
      theme.remove();
    }
  });
  it('resolves initial readiness after applying the saved stylesheet and layout', async () => {
    const { app, settings } = makeApp();
    settings.set('appearance', 'themeName', 'Skin');
    const theme = document.createElement('style');
    document.head.append(theme);
    let dispose!: () => void;
    const controller = createRoot((d) => { dispose = d; return createThemeController(app, { theme }); });
    try {
      await controller.ready;
      expect(theme.textContent).toContain('#101010');
      expect(attr('margin')).toBe('notes');
    } finally {
      controller.dispose();
      dispose();
      theme.remove();
    }
  });
  it('applies the active theme layout with its stylesheet, and caches it for the next launch', async () => {
    const t = await withController();
    t.c.apply('Skin');
    await settle();
    expect(t.theme.textContent).toContain('#101010');
    expect(attr('margin')).toBe('notes');
    expect(attr('recede')).toBe('on');
    expect(installs.ensure).toBeGreaterThan(0);
    expect(JSON.parse(localStorage.getItem(LAYOUT_LAST_KEY)!)).toEqual({ margin: 'notes', recede: 'on' });
    // Stylesheets never go to localStorage: a cached copy would reach the page without the sanitizer.
    expect(Object.keys(localStorage).filter((k) => k.startsWith('tessera:theme'))).toEqual([]);
    expect(Object.values(localStorage).join('')).not.toContain('#101010');
    expect(t.settings.store.appearance.forcedMode).toBe('dark');
    t.c.apply('');
    await settle();
    expect(attr('margin')).toBeNull();
    expect(t.settings.store.appearance.forcedMode).toBeUndefined();
    t.done();
  });

  it('previews layout on hover and restores it on leave without caching the preview', async () => {
    const t = await withController();
    const cached = localStorage.getItem(LAYOUT_LAST_KEY);
    expect(t.c.active()).toBe('builtin:mosaic');
    expect(attr('folder-color')).toBe('on');
    t.c.preview('Skin');
    await settle();
    expect(attr('margin')).toBe('notes');
    expect(t.settings.themePreviewMode()).toBe('dark');
    expect(localStorage.getItem(LAYOUT_LAST_KEY)).toBe(cached);
    t.c.preview(null);
    await settle();
    expect(attr('margin')).toBeNull();
    expect(attr('folder-color')).toBe('on');
    expect(t.settings.themePreview()).toBeNull();
    t.done();
  });

  it('layers user overrides on the theme and resets them', async () => {
    const t = await withController();
    t.c.apply('Skin');
    await settle();
    t.c.setOverride('recede', 'off');
    t.c.setOverride('rulers', 'on');
    await settle();
    expect(attr('recede')).toBeNull();
    expect(attr('rulers')).toBe('on');
    expect(attr('margin')).toBe('notes');
    expect(t.settings.store.appearance.layout).toEqual({ recede: 'off', rulers: 'on' });
    t.c.setOverride('recede', undefined);
    await settle();
    expect(attr('recede')).toBe('on');
    t.c.resetLayout();
    await settle();
    expect(attr('rulers')).toBeNull();
    expect(t.settings.store.appearance.layout).toEqual({});
    t.done();
  });

  it('toggles a two-value option, storing an override only away from the theme', async () => {
    const t = await withController();
    t.c.apply('Skin');
    await settle();
    t.c.toggle('margin');
    await settle();
    expect(attr('margin')).toBeNull();
    expect(t.settings.store.appearance.layout).toEqual({ margin: 'off' });
    t.c.toggle('margin');
    await settle();
    expect(attr('margin')).toBe('notes');
    expect(t.settings.store.appearance.layout).toEqual({});
    expect(t.commands).toContain('appearance:layout-margin');
    expect(t.commands).toContain('appearance:layout-reset');
    t.done();
  });

  it('gives Obsidian config themes no layout but still applies the overrides', async () => {
    const t = await withController();
    t.c.setOverride('focusTile', 'on');
    t.c.apply('obsidian:Imported');
    await settle();
    expect(t.theme.textContent).toContain('#202020');
    expect(attr('margin')).toBeNull();
    expect(attr('focus-tile')).toBe('on');
    expect(t.c.themeLayout('obsidian:Imported')).toEqual({});
    t.done();
  });

  it('ignores invalid overrides from a hand-edited settings file', async () => {
    const t = await withController({ '.tessera/settings.json': JSON.stringify({ appearance: { layout: { margin: '"><script>', rulers: 'on', __proto__: { recede: 'on' } } } }) });
    await settle();
    expect(t.c.overrides()).toEqual({ rulers: 'on' });
    expect(attr('rulers')).toBe('on');
    expect(attr('margin')).toBeNull();
    t.done();
  });
});

describe('layout settings round trip', () => {
  it('saves overrides and the forced scheme and reads them back', async () => {
    const t = await withController();
    t.c.apply('Skin');
    await settle();
    t.c.setOverride('palette', 'index');
    await t.settings.flush();
    const saved = JSON.parse(await t.app.fs.readText('.tessera/settings.json'));
    expect(saved.appearance.layout).toEqual({ palette: 'index' });
    expect(saved.appearance.forcedMode).toBe('dark');
    t.done();
    const again = new SettingsStore(t.app.fs);
    await again.load();
    expect(again.store.appearance.layout).toEqual({ palette: 'index' });
    expect(again.store.appearance.forcedMode).toBe('dark');
  });

  it('retains a stored Vanilla choice without rewriting its settings file', async () => {
    const t = await withController({ '.tessera/settings.json': JSON.stringify({ appearance: { themeName: '' } }) });
    await settle();
    await t.settings.flush();
    expect(t.c.active()).toBe('');
    expect(await t.app.fs.readText('.tessera/settings.json')).toBe(JSON.stringify({ appearance: { themeName: '' } }));
    t.done();
  });

  it('uses Mosaic without rewriting settings that have no stored theme', async () => {
    const path = '.tessera/settings.json';
    const before = JSON.stringify({ files: { trash: 'permanent' } });
    const t = await withController({ [path]: before });
    try {
      await t.settings.flush();
      expect(t.c.active()).toBe('builtin:mosaic');
      expect(await t.app.fs.readText(path)).toBe(before);
    } finally {
      t.done();
    }
  });
});
