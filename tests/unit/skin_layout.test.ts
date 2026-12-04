// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { applyLayout, defaultLayout, LAYOUT_CHANGE_EVENT, LAYOUT_KEYS, layoutValue, mergeLayout, parseLayout, watchLayout } from '@/core/skin/layout';
import { applyCachedLayout, cacheLayout, LAYOUT_CACHE_KEY, LAYOUT_LAST_KEY, vaultCacheId } from '@/core/skin/bootCache';

const layoutAttrs = () => [...document.documentElement.attributes].map((a) => a.name).filter((n) => n.startsWith('data-layout-'));

afterEach(() => {
  applyLayout(defaultLayout());
  localStorage.clear();
});

describe('parseLayout', () => {
  it('keeps known keys with known values only', () => {
    expect(parseLayout({ margin: 'notes', ribbon: 'sideways', bogus: 'on', focusTile: 'on' })).toEqual({ margin: 'notes', focusTile: 'on' });
  });

  it('drops wrong types, arrays and non-objects', () => {
    expect(parseLayout({ margin: ['notes'], recede: true, rulers: 1, palette: null })).toEqual({});
    expect(parseLayout(['margin'])).toEqual({});
    expect(parseLayout('margin')).toEqual({});
    expect(parseLayout(null)).toEqual({});
    expect(parseLayout(undefined)).toEqual({});
  });

  it('ignores inherited and prototype keys', () => {
    const hostile = JSON.parse('{"__proto__": {"margin": "notes"}, "constructor": {"x": 1}}');
    expect(parseLayout(hostile)).toEqual({});
    expect(parseLayout(Object.create({ margin: 'notes' }))).toEqual({});
    expect(({} as Record<string, unknown>).margin).toBeUndefined();
  });
});

describe('mergeLayout', () => {
  it('lets later layers win and fills the rest with defaults', () => {
    const merged = mergeLayout({ margin: 'notes', recede: 'on' }, { recede: 'off' });
    expect(merged.margin).toBe('notes');
    expect(merged.recede).toBe('off');
    expect(merged.focusTile).toBe('off');
    // The ribbon is the same in every skin, so it is no longer a layout option.
    expect(merged).not.toHaveProperty('ribbon');
    expect(Object.keys(merged).sort()).toEqual([...LAYOUT_KEYS].sort());
  });

  it('validates every layer', () => {
    expect(mergeLayout({ margin: 'evil' } as never, null, undefined).margin).toBe('off');
  });
});

describe('applyLayout and watchLayout', () => {
  it('writes no attribute for default values', () => {
    applyLayout(defaultLayout());
    expect(layoutAttrs()).toEqual([]);
  });

  it('writes kebab-case attributes for options that are on and removes them again', () => {
    applyLayout(mergeLayout({ searchResults: 'concordance', startScreen: 'title-page' }));
    expect(document.documentElement.getAttribute('data-layout-search-results')).toBe('concordance');
    expect(document.documentElement.getAttribute('data-layout-start-screen')).toBe('title-page');
    expect(layoutValue('searchResults')).toBe('concordance');
    applyLayout(defaultLayout());
    expect(layoutAttrs()).toEqual([]);
  });

  it('announces only the keys that changed', () => {
    applyLayout(mergeLayout({ margin: 'notes' }));
    const seen: string[][] = [];
    const on = (e: Event) => seen.push((e as CustomEvent<string[]>).detail);
    window.addEventListener(LAYOUT_CHANGE_EVENT, on);
    applyLayout(mergeLayout({ margin: 'notes', rulers: 'on' }));
    applyLayout(mergeLayout({ margin: 'notes', rulers: 'on' }));
    window.removeEventListener(LAYOUT_CHANGE_EVENT, on);
    expect(seen).toEqual([['rulers']]);
  });

  it('calls a watcher now and on changes of its own key only', () => {
    const calls: string[] = [];
    const stop = watchLayout('recede', (v) => calls.push(v));
    applyLayout(mergeLayout({ rulers: 'on' }));
    applyLayout(mergeLayout({ rulers: 'on', recede: 'on' }));
    stop();
    applyLayout(defaultLayout());
    expect(calls).toEqual(['off', 'on']);
  });

  it('reads an unknown attribute value as the default', () => {
    document.documentElement.dataset.layoutMargin = 'bogus';
    expect(layoutValue('margin')).toBe('off');
    delete document.documentElement.dataset.layoutMargin;
  });
});

describe('boot cache', () => {
  it('stores the last layout and applies a vault layout without foreign attributes', () => {
    cacheLayout('electron:a1', { margin: 'notes' });
    expect(JSON.parse(localStorage.getItem(LAYOUT_LAST_KEY)!)).toEqual({ margin: 'notes' });
    document.documentElement.dataset.layoutRulers = 'on';
    applyCachedLayout('electron:a1');
    expect(layoutAttrs()).toEqual(['data-layout-margin']);
    applyCachedLayout('electron:b2');
    expect(layoutAttrs()).toEqual([]);
  });

  it('refuses unsafe keys and values from a tampered cache', () => {
    localStorage.setItem(LAYOUT_CACHE_KEY, JSON.stringify({ vaults: { 'id:V': { margin: 'notes"><x', 'on-click': 'x', rulers: 'on' } } }));
    applyCachedLayout('V');
    expect(layoutAttrs()).toEqual(['data-layout-rulers']);
  });

  it('keeps an id named __proto__ an ordinary entry', () => {
    cacheLayout('__proto__', { recede: 'on' });
    applyCachedLayout('__proto__');
    expect(layoutAttrs()).toEqual(['data-layout-recede']);
    expect(({} as Record<string, unknown>).recede).toBeUndefined();
  });

  it('keys vaults by stable id, never by name', () => {
    const a = { kind: 'electron', name: 'Notes', vault: { id: 'a1' } };
    const b = { kind: 'electron', name: 'Notes', vault: { id: 'b2' } };
    expect(vaultCacheId(a)).not.toBe(vaultCacheId(b));
    expect(vaultCacheId({ kind: 'opfs', name: 'Notes' })).toBeNull();
    cacheLayout(vaultCacheId(a), { margin: 'notes' });
    applyCachedLayout(vaultCacheId(b));
    expect(layoutAttrs()).toEqual([]);
    // Without an id nothing per-vault is read or written; the inline script's last layout stays.
    document.documentElement.dataset.layoutRecede = 'on';
    applyCachedLayout(vaultCacheId({ kind: 'memory', name: 'Notes' }));
    expect(layoutAttrs()).toEqual(['data-layout-recede']);
  });

  it('drops entries keyed by vault name and stylesheets cached by earlier versions', () => {
    localStorage.setItem(LAYOUT_CACHE_KEY, JSON.stringify({ vaults: { 'v:Notes': { margin: 'notes' } } }));
    localStorage.setItem('tessera:theme:Notes', JSON.stringify({ key: 'x', css: 'body{}' }));
    cacheLayout('electron:a1', {});
    expect(Object.keys(JSON.parse(localStorage.getItem(LAYOUT_CACHE_KEY)!).vaults)).toEqual(['id:electron:a1']);
    expect(localStorage.getItem('tessera:theme:Notes')).toBeNull();
  });
});

describe('graphMosaic', () => {
  it('starts on, so every theme shows the graph toggle and no attribute is written', () => {
    expect(defaultLayout().graphMosaic).toBe('on');
    applyLayout(defaultLayout());
    expect(layoutValue('graphMosaic')).toBe('on');
    expect(layoutAttrs()).not.toContain('data-layout-graph-mosaic');
  });

  it('keeps saved choices: an explicit on or off survives parsing and merging', () => {
    expect(parseLayout({ graphMosaic: 'on' })).toEqual({ graphMosaic: 'on' });
    expect(mergeLayout({ graphMosaic: 'on' }, { graphMosaic: 'off' }).graphMosaic).toBe('off');
    applyLayout(mergeLayout({ graphMosaic: 'off' }));
    expect(layoutValue('graphMosaic')).toBe('off');
    expect(document.documentElement.dataset.layoutGraphMosaic).toBe('off');
  });
});
