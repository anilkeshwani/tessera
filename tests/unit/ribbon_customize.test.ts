import { describe, expect, test } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { DEFAULT_SETTINGS, parseRibbonCustomization, SettingsStore } from '@/core/settings';
import { isDefaultRibbon, mergeRibbonOrder, moveRibbonItem, orderedRibbonItems } from '@/ui/shell/ribbonModel';

const defaults = ['view:files', 'view:search', 'graph', 'action:early', 'action:late'];
const id = (value: string) => value;

describe('ribbon customization', () => {
  test('a fresh vault keeps pane order, graph and action order', () => {
    expect(orderedRibbonItems(defaults, [], id)).toEqual(defaults);
  });

  test('saved order mixes every kind; unseen items follow in default order', () => {
    expect(orderedRibbonItems(defaults, ['action:late', 'view:search'], id)).toEqual(['action:late', 'view:search', 'view:files', 'graph', 'action:early']);
  });

  test('unknown ids stay in the merged order but do not render', () => {
    const saved = ['action:disabled', 'graph', 'view:missing'];
    expect(mergeRibbonOrder(defaults, saved)).toEqual([...saved, 'view:files', 'view:search', 'action:early', 'action:late']);
    expect(orderedRibbonItems(defaults, saved, id)).toEqual(['graph', 'view:files', 'view:search', 'action:early', 'action:late']);
  });

  test('a late action appends until it has a saved position', () => {
    const saved = ['graph', 'view:search', 'view:files'];
    const late = [...defaults, 'action:new'];
    expect(orderedRibbonItems(late, saved, id).at(-1)).toBe('action:new');
    const moved = moveRibbonItem(late, saved, 'action:new', 'view:search', false);
    expect(orderedRibbonItems(defaults, moved, id)).not.toContain('action:new');
    expect(orderedRibbonItems(late, moved, id).slice(0, 3)).toEqual(['graph', 'action:new', 'view:search']);
  });

  test('hidden and disabled ids survive moving another item', () => {
    const saved = ['view:files', 'action:disabled', 'view:search', 'graph'];
    const moved = moveRibbonItem(defaults, saved, 'graph', 'view:files', false);
    expect(moved).toContain('action:disabled');
    expect(orderedRibbonItems(defaults, moved, id, ['view:search', 'action:disabled'])).toEqual(['graph', 'view:files', 'action:early', 'action:late']);
    expect(orderedRibbonItems(defaults, moved, id)).toContain('view:search');
  });

  test('moves by visible neighbors without deleting hidden entries', () => {
    expect(moveRibbonItem(defaults, [], 'view:files', 'graph', true)).toEqual(['view:search', 'graph', 'view:files', 'action:early', 'action:late']);
  });

  test('a stale move leaves the merged order alone', () => {
    expect(moveRibbonItem(defaults, [], 'gone', 'graph', false)).toEqual(defaults);
    expect(moveRibbonItem(defaults, [], 'graph', 'graph', false)).toEqual(defaults);
  });

  test('hiding everything leaves an empty reorderable zone', () => {
    expect(orderedRibbonItems(defaults, [], id, defaults)).toEqual([]);
  });

  test('reset restores order and visibility and hides the toggle', () => {
    const reset = parseRibbonCustomization(undefined);
    expect(reset).toEqual(DEFAULT_SETTINGS.appearance.ribbonCustomization);
    expect(orderedRibbonItems(defaults, reset.order, id, reset.hidden)).toEqual(defaults);
    expect(reset.showSidebarToggle).toBe(false);
  });

  test('reset is disabled after returning to the default order, unless unavailable preferences remain', () => {
    const config = { order: defaults, hidden: [], showSidebarToggle: false };
    expect(isDefaultRibbon(defaults, config)).toBe(true);
    expect(isDefaultRibbon(defaults, { ...config, order: [...defaults, 'action:disabled'] })).toBe(false);
    expect(isDefaultRibbon(defaults, { ...config, hidden: ['action:disabled'] })).toBe(false);
  });
});

describe('ribbon settings validation', () => {
  test.each([undefined, null, true, 42, 'wrong', [], { order: {}, hidden: 'graph', showSidebarToggle: 'true' }])('falls back safely for %j', (value) => {
    expect(parseRibbonCustomization(value)).toEqual({ order: [], hidden: [], showSidebarToggle: false });
  });

  test('keeps valid unknown ids, rejects pinned ids and removes duplicates', () => {
    expect(parseRibbonCustomization({ order: ['graph', null, 'sidebar', 'manage', 'view:', 4, 'action:disabled', 'graph'], hidden: ['view:unknown', 'view:unknown', {}], showSidebarToggle: true })).toEqual({ order: ['graph', 'action:disabled'], hidden: ['view:unknown'], showSidebarToggle: true });
  });

  test('load validates persisted values and flush keeps unavailable plugins', async () => {
    const fs = new MemoryFS('Ribbon test', { '.tessera/settings.json': JSON.stringify({ appearance: { ribbonCustomization: { order: {}, hidden: ['action:disabled', null], showSidebarToggle: 'yes' } } }) });
    const settings = new SettingsStore(fs);
    await settings.load();
    expect(settings.store.appearance.ribbonCustomization).toEqual({ order: [], hidden: ['action:disabled'], showSidebarToggle: false });
    settings.set('appearance', 'ribbonCustomization', 'order', ['action:disabled', 'graph']);
    await settings.flush();
    const reloaded = new SettingsStore(fs);
    await reloaded.load();
    expect(reloaded.store.appearance.ribbonCustomization.order).toEqual(['action:disabled', 'graph']);
  });
});
