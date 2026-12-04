// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import type { Command } from '@/core/commands';
import { createCommandsProvider } from '@/features/core/palette/commandsProvider';
import { paletteData } from '@/features/core/commandPalette';

const cmds = (names: string[]): Command[] => names.map((name) => ({ id: name.toLowerCase().replace(/\W+/g, '-'), name }));
const NAMES = ['Editor: Toggle bold', 'Editor: Toggle italic', 'Files: Open in new window', 'Graph: Open local graph', 'Window: Toggle left sidebar', 'Zoom in', 'Zoom out'];

function fakeApp(data: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...data };
  const execute = vi.fn();
  const app = {
    settings: { data: (k: string, d: unknown) => store[k] ?? d, setData: (k: string, v: unknown) => void (store[k] = v) },
    commands: { available: () => cmds(NAMES), primaryBinding: () => undefined, execute },
  } as unknown as App;
  return { app, store, execute };
}
const id = (name: string) => cmds([name])[0].id;
const names = (s: { items: { cmd: Command }[] }) => s.items.map((i) => i.cmd.name);

afterEach(() => vi.useRealTimers());

describe('commands provider sections', () => {
  it('lists recently used commands, newest first, above the rest', () => {
    const { app } = fakeApp({ 'command-palette': { recent: [id('Zoom in'), id('Graph: Open local graph')], pinned: [] } });
    const r = createCommandsProvider(app).query('');
    expect(r.sections.map((s) => s.label)).toEqual(['Recently used', 'Commands']);
    expect(names(r.sections[0])).toEqual(['Zoom in', 'Graph: Open local graph']);
    expect(names(r.sections[1])).not.toContain('Zoom in');
    expect(r.sections[0].items.length + r.sections[1].items.length).toBe(NAMES.length);
    expect(r.total).toBe(NAMES.length);
  });

  it('caps the recent section and ignores recents that no longer exist', () => {
    const recent = [...NAMES.map(id), 'gone:command'];
    const r = createCommandsProvider(fakeApp({ 'command-palette': { recent, pinned: [] } }).app).query('');
    expect(r.sections[0].items).toHaveLength(5);
  });

  it('keeps pinned commands first in the Commands section', () => {
    const { app } = fakeApp({ 'command-palette': { recent: [], pinned: [id('Zoom out')] } });
    const r = createCommandsProvider(app).query('');
    expect(r.sections.filter((s) => s.items.length).map((s) => s.label)).toEqual(['Commands']);
    expect(names(r.sections[1])[0]).toBe('Zoom out');
  });

  it('splits matching recents from the rest for a short query and ranks everything together for a long one', () => {
    const { app } = fakeApp({ 'command-palette': { recent: [id('Window: Toggle left sidebar')], pinned: [] } });
    const p = createCommandsProvider(app);
    const short = p.query('tog');
    expect(short.sections.map((s) => s.label)).toEqual(['Recently used', 'Commands']);
    expect(names(short.sections[0])).toEqual(['Window: Toggle left sidebar']);
    expect(short.matches).toBe(3);
    const long = p.query('toggle');
    expect(long.sections).toHaveLength(1);
    expect(long.sections[0].label).toBeUndefined();
    expect(long.matches).toBe(3);
  });

  it('returns match ranges for highlighting and an empty list for no match', () => {
    const p = createCommandsProvider(fakeApp().app);
    const r = p.query('zoom');
    expect(r.sections.flatMap((s) => s.items).every((i) => i.ranges && i.ranges.length > 0)).toBe(true);
    expect(p.query('qqqqq').matches).toBe(0);
  });
});

describe('running a command', () => {
  it('stores it as the most recent, persisted in the palette data, and executes it after the dialog closes', () => {
    vi.useFakeTimers();
    const { app, store, execute } = fakeApp({ 'command-palette': { recent: [id('Zoom in')], pinned: [id('Zoom out')] } });
    const p = createCommandsProvider(app);
    const item = p.query('').sections.flatMap((s) => s.items).find((i) => i.cmd.name === 'Files: Open in new window')!;
    p.choose(item, { mod: false, alt: false, shift: false }, '');
    expect(paletteData(app)).toEqual({ pinned: [id('Zoom out')], recent: [id('Files: Open in new window'), id('Zoom in')] });
    expect(store['command-palette']).toBeDefined();
    expect(execute).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(execute).toHaveBeenCalledWith(id('Files: Open in new window'));
    // The next palette instance shows it first.
    expect(names(createCommandsProvider(app).query('').sections[0])[0]).toBe('Files: Open in new window');
  });
});
