import { createEffect, createRoot } from 'solid-js';
import { describe, expect, it } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { propertiesCollapsed, rememberProperties } from '@/editor/properties/propertyDisplayState';

describe('document properties view state', () => {
  it('remembers both states per note and survives a settings reload without writing notes', async () => {
    const fs = new MemoryFS('Synthetic properties', { 'Example.md': '---\ndate: 2026-12-04\n---\nBody\n' });
    const settings = new SettingsStore(fs);
    const app = { settings } as App;
    settings.set('editor', 'properties', 'collapsed');
    expect(propertiesCollapsed(app, 'Example.md')).toBe(true);
    rememberProperties(app, 'Example.md', false);
    expect(propertiesCollapsed(app, 'Example.md')).toBe(false);
    expect(propertiesCollapsed(app, 'Other.md')).toBe(true);
    settings.set('editor', 'properties', 'visible');
    rememberProperties(app, 'Other.md', true);
    await settings.flush();
    const restored = new SettingsStore(fs);
    await restored.load();
    expect(propertiesCollapsed({ settings: restored } as App, 'Example.md')).toBe(false);
    expect(propertiesCollapsed({ settings: restored } as App, 'Other.md')).toBe(true);
    expect(await fs.readText('Example.md')).toBe('---\ndate: 2026-12-04\n---\nBody\n');
  });

  it('notifies readers when a note joins an existing remembered map', () => {
    const settings = new SettingsStore(new MemoryFS('Synthetic properties'));
    const app = { settings } as App;
    rememberProperties(app, 'First.md', true);
    const seen: boolean[] = [];
    const dispose = createRoot((d) => {
      createEffect(() => seen.push(propertiesCollapsed(app, 'Second.md')));
      return d;
    });
    rememberProperties(app, 'Second.md', true);
    rememberProperties(app, 'Second.md', false);
    dispose();
    expect(seen).toEqual([false, true, false]);
  });

  it('bounds remembered notes and keeps the most recently toggled note', async () => {
    const settings = new SettingsStore(new MemoryFS('Synthetic properties'));
    const app = { settings } as App;
    for (let i = 0; i < 305; i++) rememberProperties(app, `Note ${i}.md`, true);
    expect(settings.data<{ order: string[] }>('properties-document-state', { order: [] }).order).toHaveLength(300);
    expect(propertiesCollapsed(app, 'Note 0.md')).toBe(false);
    expect(propertiesCollapsed(app, 'Note 304.md')).toBe(true);
    rememberProperties(app, 'Note 5.md', true);
    rememberProperties(app, 'Note 305.md', true);
    expect(propertiesCollapsed(app, 'Note 5.md')).toBe(true);
    expect(propertiesCollapsed(app, 'Note 6.md')).toBe(false);
    await settings.flush();
  });
});
