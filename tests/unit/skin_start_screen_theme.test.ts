// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cacheLastTheme, LAST_THEME_KEY, readLastBuiltinTheme } from '@/core/skin/bootCache';
import { applyStartScreenTheme, START_THEME_ID } from '@/features/customize/themes/startTheme';
import { BUILTIN_THEMES } from '@/features/customize/themes/builtin';
import { decorateStartScreen, readVaultSummary, summarizeNotes } from '@/features/skin/shell/vaultMosaic';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('last built-in theme memory', () => {
  const known = (id: string) => id === 'editorial';

  it('stores the built-in id and remembers Vanilla for other choices', () => {
    cacheLastTheme('builtin:editorial');
    expect(localStorage.getItem(LAST_THEME_KEY)).toBe('"editorial"');
    expect(readLastBuiltinTheme(known)).toBe('editorial');
    cacheLastTheme('My vault theme');
    expect(localStorage.getItem(LAST_THEME_KEY)).toBe('"vanilla"');
    cacheLastTheme('obsidian:Minimal');
    expect(localStorage.getItem(LAST_THEME_KEY)).toBe('"vanilla"');
  });

  it('rejects ids the catalog does not know and malformed values', () => {
    localStorage.setItem(LAST_THEME_KEY, '"evil"');
    expect(readLastBuiltinTheme(known)).toBeNull();
    localStorage.setItem(LAST_THEME_KEY, '{"id":"editorial"}');
    expect(readLastBuiltinTheme(known)).toBeNull();
    localStorage.setItem(LAST_THEME_KEY, '"editorial"; } body { display:none');
    expect(readLastBuiltinTheme(known)).toBeNull();
  });
});

describe('start screen theme', () => {
  it('loads the stored built-in theme from the bundle and applies it', async () => {
    localStorage.setItem(LAST_THEME_KEY, '"editorial"');
    applyStartScreenTheme();
    await expect.poll(() => document.getElementById(START_THEME_ID)?.textContent ?? '').toContain('--accent');
    // Nothing but the id goes to storage.
    expect(Object.values(localStorage).join('')).not.toContain('--accent');
  });

  it('applies nothing for a vault theme or an unknown id', async () => {
    cacheLastTheme('Some vault theme');
    applyStartScreenTheme();
    localStorage.setItem(LAST_THEME_KEY, '"nope"');
    applyStartScreenTheme();
    await new Promise((r) => setTimeout(r, 50));
    expect(document.getElementById(START_THEME_ID)).toBeNull();
  });

  it('does not apply a load that was cancelled', async () => {
    localStorage.setItem(LAST_THEME_KEY, '"editorial"');
    applyStartScreenTheme()();
    await new Promise((r) => setTimeout(r, 100));
    expect(document.getElementById(START_THEME_ID)).toBeNull();
  });

  it('does not install delayed CSS after cancellation and a vault theme has applied', async () => {
    localStorage.setItem(LAST_THEME_KEY, '"editorial"');
    let resolve!: (css: string) => void;
    vi.spyOn(BUILTIN_THEMES.find((theme) => theme.id === 'editorial')!, 'load')
      .mockImplementation(() => new Promise((r) => { resolve = r; }));
    const cancel = applyStartScreenTheme();
    cancel();
    const vaultTheme = document.createElement('style');
    vaultTheme.textContent = ':root { --accent: blue; }';
    document.head.append(vaultTheme);
    resolve(':root { --accent: red; }');
    await Promise.resolve();
    await Promise.resolve();
    expect(document.getElementById(START_THEME_ID)).toBeNull();
    expect(document.head.lastElementChild).toBe(vaultTheme);
  });
});

describe('start screen note counts', () => {
  it('adds a count to each row in non-mosaic layouts and no tiles', () => {
    localStorage.setItem('tessera:vault-mosaic:B', JSON.stringify(summarizeNotes([{ path: 'a.md', mtime: Date.now() }, { path: 'x/b.md', mtime: 0 }])));
    expect(readVaultSummary('B')?.total).toBe(2);
    const panel = document.createElement('div');
    panel.innerHTML = '<div class="start-vault" data-vault="B"><span class="start-vault-text"></span></div>';
    document.body.append(panel);
    const off = decorateStartScreen(panel, 'console');
    expect(panel.querySelector('.start-vault-count')?.textContent).toBe('2 notes');
    expect(panel.querySelector('.start-mosaic')).toBeNull();
    off();
    expect(panel.querySelector('.start-vault-count')).toBeNull();
  });
});
