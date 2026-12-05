// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { DEFAULT_SETTINGS, parseRibbonCustomization, SettingsStore } from '@/core/settings';
import { isDefaultRibbon, mergeRibbonOrder, moveRibbonItem, orderedRibbonItems } from '@/ui/shell/ribbonModel';
import { installRibbonCustomization, ribbonOrderAfterMove } from '@/ui/shell/ribbonCustomize';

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
    const saved = ['view:files', 'view:search', 'action:early', 'view:unregistered', 'graph'];
    const moved = moveRibbonItem(defaults, saved, 'view:files', 'graph', true);
    expect(moved).toEqual(['view:search', 'action:early', 'view:unregistered', 'graph', 'view:files', 'action:late']);
    expect(orderedRibbonItems(defaults, moved, id, ['action:early'])).toEqual(['view:search', 'graph', 'view:files', 'action:late']);
  });

  test('no-op moves keep an unsaved order unsaved', () => {
    expect(ribbonOrderAfterMove(defaults, [], 'view:files', 'view:search', false)).toBeNull();
    expect(ribbonOrderAfterMove(defaults, [], 'action:late', 'action:early', true)).toBeNull();
  });

  test('a move saves only the necessary prefix and preserves existing preferences', () => {
    const saved = ribbonOrderAfterMove(defaults, [], 'view:search', 'view:files', false)!;
    expect(saved).toEqual(['view:search']);
    expect(mergeRibbonOrder(['view:new', ...defaults], saved)).toEqual(['view:search', 'view:new', 'view:files', 'graph', 'action:early', 'action:late']);
    const pinned = ['action:disabled', 'view:files'];
    expect(ribbonOrderAfterMove(defaults, pinned, 'graph', 'view:files', false)).toEqual(['action:disabled', 'graph', 'view:files']);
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

describe('ribbon gestures', () => {
  afterEach(() => { vi.useRealTimers(); document.body.replaceChildren(); });

  function setup() {
    const bar = document.createElement('div');
    const zone = document.createElement('div');
    const live = document.createElement('div');
    const buttons = defaults.map((id, i) => {
      const button = document.createElement('button');
      button.className = 'ws-ribbon-btn';
      button.dataset.ribbonItem = id;
      button.setAttribute('aria-label', id);
      button.hasPointerCapture = () => false;
      button.scrollIntoView = () => {};
      button.getBoundingClientRect = () => new DOMRect(0, i * 40, 48, 40);
      return button;
    });
    zone.append(...buttons);
    zone.getBoundingClientRect = () => new DOMRect(0, 0, 48, 400);
    bar.append(zone, live);
    document.body.append(bar);
    const settings = new SettingsStore(new MemoryFS('Gestures'));
    const write = vi.spyOn(settings, 'set');
    const app = { settings } as unknown as App;
    const control = installRibbonCustomization(app, bar, () => defaults.map((id) => ({ id, title: id, icon: 'file' })), live);
    const pointer = (type: string, pointerType = 'mouse', y = 20) => {
      const event = new PointerEvent(type, { pointerId: 1, pointerType, clientX: 24, clientY: y });
      Object.defineProperty(event, 'timeStamp', { value: performance.now() });
      return event;
    };
    return { bar, zone, live, button: buttons[0], write, control, pointer };
  }

  test('a drop in the original slot neither saves nor announces', () => {
    const { button, write, live, control, pointer } = setup();
    control.drag(button, [pointer('pointerdown')]);
    button.dispatchEvent(pointer('pointermove', 'mouse', 30));
    button.dispatchEvent(pointer('pointerup', 'mouse', 20));
    expect(write).not.toHaveBeenCalled();
    expect(live.textContent).toBe('');
    control.dispose();
  });

  test.each(['pointermove', 'pointerup', 'pointercancel', 'scroll', 'dispose'])('touch %s cancels a pending long press', (type) => {
    vi.useFakeTimers();
    const { bar, zone, button, write, control, pointer } = setup();
    control.drag(button, [pointer('pointerdown', 'touch')]);
    vi.advanceTimersByTime(200);
    if (type === 'scroll') zone.dispatchEvent(new Event('scroll'));
    else if (type === 'dispose') control.dispose();
    else button.dispatchEvent(pointer(type, 'touch', type === 'pointermove' ? 26 : 20));
    vi.advanceTimersByTime(500);
    expect(bar.classList.contains('is-dragging')).toBe(false);
    expect(write).not.toHaveBeenCalled();
    control.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('touch holds within the threshold activate and Escape is intercepted only during a drag', () => {
    vi.useFakeTimers();
    const { bar, button, control, pointer } = setup();
    control.drag(button, [pointer('pointerdown', 'touch')]);
    const escape = () => {
      const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true });
      button.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(escape()).toBe(false);
    button.dispatchEvent(pointer('pointermove', 'touch', 22));
    vi.advanceTimersByTime(401);
    expect(bar.classList.contains('is-dragging')).toBe(true);
    expect(escape()).toBe(true);
    expect(bar.classList.contains('is-dragging')).toBe(false);
    control.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('repeated boundary announcements change the live text', () => {
    const { live, button, control } = setup();
    const event = new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true });
    control.key(event, button);
    const first = live.textContent;
    expect(first?.replace(/\u200b/g, '')).toBe('view:files is already first');
    control.key(event, button);
    expect(live.textContent?.replace(/\u200b/g, '')).toBe('view:files is already first');
    expect(live.textContent).not.toBe(first);
    control.dispose();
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
