import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { DEFAULT_LOCAL_OPTIONS, loadOptions, type LocalGraphOptions } from '@/features/graph/settings';
import { builtinGraphPresets, defaultGraphOptions, exportGraphPreset, GRAPH_PRESETS_FILE, GraphPresetStore, importGraphPreset, parseGraphOptions, parseGraphTabSnapshot, parseSnapshot, presetModified, type GraphPreset } from '@/features/graph/presets';
import { LayoutEngine } from '@/features/graph/layoutCore';

const changed: LocalGraphOptions = {
  search: 'path:Ideas', showTags: true, showAttachments: true, showDiagrams: false, existingOnly: false, showOrphans: true,
  groups: [{ query: 'tag:#science', color: '#aabbcc' }, { query: 'path:Ideas', color: '#ccbb00' }],
  hiddenLinkTypes: ['supports'], showArrows: true, pinDragged: false, textFade: 2,
  nodeSize: 3, linkThickness: 5, centerForce: .2, repelForce: 20, linkForce: .8, linkDistance: 300,
  depth: 4, incoming: false, outgoing: false, neighborLinks: false,
};
const layout = { camera: { x: 12, y: -9, zoom: 2 }, pins: [{ id: 'Ideas/Map.md', x: 50, y: 75 }] };
const preset = (scope: 'global' | 'local' = 'global'): GraphPreset => ({ id: 'preset:test', name: 'Ideas', scope, options: structuredClone(changed), includeLayout: true, layout: structuredClone(layout) });
function env() {
  const fs = new MemoryFS('Synthetic presets');
  const app = { fs, ui: { notice: vi.fn() } } as unknown as App;
  return { fs, app, store: new GraphPresetStore(app) };
}

describe('graph preset snapshots', () => {
  it('shows diagrams in existing presets and honors a stored setting', () => {
    expect(parseGraphOptions({}, 'global').showDiagrams).toBe(true);
    const app = { settings: { data: () => ({ global: { showDiagrams: false } }) } } as unknown as App;
    expect(loadOptions(app, 'global').showDiagrams).toBe(false);
    expect(loadOptions(app, 'local').showDiagrams).toBe(true);
  });

  it('covers every graph setting with a non-default round trip', () => {
    expect(Object.keys(changed).sort()).toEqual(Object.keys(DEFAULT_LOCAL_OPTIONS).sort());
    for (const scope of ['global', 'local'] as const) {
      const p = preset(scope);
      const back = importGraphPreset(exportGraphPreset(p));
      const applied = parseSnapshot(back, scope);
      for (const key of Object.keys(changed) as (keyof LocalGraphOptions)[]) {
        expect(changed[key], key).not.toEqual(DEFAULT_LOCAL_OPTIONS[key]);
        expect(applied.options[key], key).toEqual(changed[key]);
      }
      expect(applied.layout).toEqual(layout);
      expect(presetModified(p, applied)).toBe(false);
      applied.options.groups.reverse();
      expect(presetModified(p, applied)).toBe(true);
      expect(p.options.groups[0].query).toBe('tag:#science');
    }
  });

  it('detects every setting change and layout changes only when included', () => {
    const p = { ...preset(), options: defaultGraphOptions('local') };
    for (const key of Object.keys(changed) as (keyof LocalGraphOptions)[]) {
      const options = { ...p.options, [key]: changed[key] };
      expect(presetModified(p, { ...p, options }), key).toBe(true);
    }
    expect(presetModified(p, { ...p, layout: { ...layout, camera: { ...layout.camera, zoom: 3 } } })).toBe(true);
    expect(presetModified(p, { ...p, layout: { ...layout, pins: [] } })).toBe(true);
    expect(presetModified({ ...p, includeLayout: false }, { ...p, includeLayout: false, layout: undefined })).toBe(false);
    expect(presetModified(p, { ...p, includeLayout: false })).toBe(true);
  });

  it('treats invalid editor options as modified without throwing during rendering', () => {
    const p = preset();
    for (const options of [
      { ...p.options, groups: Array(65).fill({ query: '', color: '#aabbcc' }) },
      { ...p.options, groups: [{ query: '', color: 'invalid' }] },
    ]) {
      expect(presetModified(p, { ...p, options })).toBe(true);
      expect(presetModified({ ...p, options }, { ...p, options })).toBe(true);
    }
  });

  it('exports no layout when the checkbox is off', () => {
    expect(JSON.parse(exportGraphPreset({ ...preset(), includeLayout: false })).layout).toBeUndefined();
  });

  it('restores tab layouts stored as JSON or as objects', () => {
    const snapshot = preset();
    expect(parseGraphTabSnapshot(snapshot, 'global')).toEqual(parseSnapshot(snapshot, 'global'));
    expect(parseGraphTabSnapshot({ ...snapshot, layout: { ...layout, pins: JSON.stringify(layout.pins) } }, 'global')).toEqual(parseSnapshot(snapshot, 'global'));
  });

  it('validates the pin JSON in workspace snapshots', () => {
    for (const pins of ['{', '{}', JSON.stringify([{ id: 'A', x: '0', y: 0 }]), ' '.repeat(4_000_001)]) {
      expect(() => parseGraphTabSnapshot({ ...preset(), layout: { ...layout, pins } }, 'global')).toThrow();
    }
  });
});

describe('graph preset validation', () => {
  it('drops unknown and prototype keys and keeps queries as text', () => {
    const raw = JSON.parse(exportGraphPreset(preset()));
    raw.readonly = true;
    raw.id = 'builtin:notes';
    raw.extra = '<script>alert(1)</script>';
    raw.options.constructor = { prototype: { polluted: true } };
    raw.options.groups[0] = { color: '#AABBCC', query: '<img src=x onerror=alert(1)>', execute: 'alert(1)' };
    const p = importGraphPreset(JSON.stringify(raw).replace('"options":{', '"options":{"__proto__":{"polluted":true},'));
    expect(p).not.toHaveProperty('readonly');
    expect(p).not.toHaveProperty('id');
    expect(p.options).not.toHaveProperty('extra');
    expect(Object.hasOwn(p.options, 'constructor')).toBe(false);
    expect(Object.hasOwn(p.options, '__proto__')).toBe(false);
    expect(p.options.groups[0]).toEqual({ color: '#aabbcc', query: '<img src=x onerror=alert(1)>' });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it('bounds numbers and text, normalizes hidden types and supplies missing settings', () => {
    const out = parseGraphOptions({ depth: 999, nodeSize: -5, linkDistance: 1e10, search: 'x'.repeat(5000), hiddenLinkTypes: ['Z', 'a', 'z'] }, 'local');
    expect(out).toMatchObject({ depth: 5, nodeSize: .3, linkDistance: 500, incoming: true, hiddenLinkTypes: ['a', 'z'] });
    expect(out.search).toHaveLength(4096);
    const raw = JSON.parse(exportGraphPreset(preset()));
    raw.layout.camera.zoom = 1e10;
    expect(importGraphPreset(JSON.stringify(raw)).layout?.camera.zoom).toBe(8);
  });

  it.each([
    { version: 2 }, { scope: 'other' }, { name: '' }, { name: {} }, { includeLayout: 'yes' },
    { options: { groups: [{ query: 'x', color: 'url(https://invalid)' }] } },
    { options: { groups: Array(65).fill({ query: '', color: '#ffffff' }) } },
    { options: { showTags: 1 } }, { options: { depth: '5' } },
    { options: { hiddenLinkTypes: [null] } }, { options: [] },
    { layout: { camera: { x: 0, y: 0, zoom: 1 }, pins: [layout.pins[0], layout.pins[0]] } },
    { layout: null },
  ])('rejects malformed input %j', (patch) => {
    const raw = { ...JSON.parse(exportGraphPreset(preset())), ...patch };
    expect(() => importGraphPreset(JSON.stringify(raw))).toThrow();
  });

  it('rejects non-finite values, oversized JSON and invalid JSON', () => {
    expect(() => parseGraphOptions({ nodeSize: NaN }, 'global')).toThrow();
    expect(() => parseGraphOptions({ repelForce: Infinity }, 'global')).toThrow();
    expect(() => importGraphPreset(' '.repeat(4_000_001))).toThrow();
    expect(() => importGraphPreset('{')).toThrow();
  });
});

describe('vault preset storage', () => {
  it.each(['stat', 'readText'] as const)('retries a failed %s before changing defaults without losing saved presets', async (method) => {
    const { fs, app, store } = env();
    const saved = preset();
    await fs.writeText(GRAPH_PRESETS_FILE, JSON.stringify({ version: 1, presets: [saved], defaults: { local: 'builtin:tags' } }));
    const read = vi.spyOn(fs, method).mockRejectedValueOnce(new Error('Read failed'));
    const write = vi.spyOn(fs, 'writeText');
    await expect(store.load()).rejects.toThrow('Read failed');
    expect(store.ready()).toBe(false);
    expect(app.ui.notice).toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    await store.setDefault('global', 'builtin:notes');
    expect(read).toHaveBeenCalledTimes(2);
    expect(store.ready()).toBe(true);
    expect(JSON.parse(await fs.readText(GRAPH_PRESETS_FILE))).toEqual({
      version: 1, presets: [saved], defaults: { local: 'builtin:tags', global: 'builtin:notes' },
    });
  });

  it('blocks every write while storage is unreadable and permits recovery', async () => {
    const { fs, store } = env();
    await fs.writeText(GRAPH_PRESETS_FILE, '{damaged');
    const write = vi.spyOn(fs, 'writeText');
    await expect(store.load()).rejects.toThrow();
    await expect(store.setDefault('global', 'builtin:notes')).rejects.toThrow();
    await expect(store.save(preset())).rejects.toThrow();
    await expect(store.delete('preset:test')).rejects.toThrow();
    expect(store.ready()).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(await fs.readText(GRAPH_PRESETS_FILE)).toBe('{damaged');
    await fs.writeText(GRAPH_PRESETS_FILE, JSON.stringify({ version: 1, presets: [preset()], defaults: {} }));
    await store.load();
    expect(store.ready()).toBe(true);
    expect(store.find('preset:test', 'global')).toEqual(preset());
  });

  it('does not write on load, reads or an unchanged default', async () => {
    const { fs, store } = env();
    const write = vi.spyOn(fs, 'writeText');
    await store.load();
    store.list('global');
    expect(write).not.toHaveBeenCalled();
    await store.setDefault('global', 'builtin:notes');
    await store.setDefault('global', 'builtin:notes');
    expect(write).toHaveBeenCalledTimes(1);
  });

  it('keeps separate defaults, persists copies and clears a deleted default', async () => {
    const { fs, app, store } = env();
    const a = await store.save(preset());
    const b = await store.save(preset('local'));
    await store.setDefault('global', a.id);
    await store.setDefault('local', b.id);
    const reopened = new GraphPresetStore(app);
    await reopened.load();
    expect(reopened.default('global')).toEqual(a);
    expect(reopened.default('local')).toEqual(b);
    await expect(store.setDefault('global', b.id)).rejects.toThrow();
    await store.delete(a.id);
    expect(store.default('global')).toBeUndefined();
    expect(store.default('local')).toEqual(b);
    expect(JSON.parse(await fs.readText(GRAPH_PRESETS_FILE)).defaults).toEqual({ local: b.id });
  });

  it('protects built-ins and recovers invalid defaults and individual records', async () => {
    const { app, fs, store } = env();
    await expect(store.save(preset(), 'builtin:notes')).rejects.toThrow();
    await fs.writeText(GRAPH_PRESETS_FILE, JSON.stringify({ version: 1, defaults: { global: 'missing', local: 'builtin:tags' }, presets: [{ ...preset(), options: null }, { ...preset(), id: 'preset:valid' }] }));
    const reopened = new GraphPresetStore(app);
    await reopened.load();
    expect(reopened.default('global')).toBeUndefined();
    expect(reopened.default('local')?.name).toBe('Tags and notes');
    expect(reopened.list('global')).toHaveLength(4);
    await reopened.delete('builtin:notes');
    expect(reopened.find('builtin:notes', 'global')?.readonly).toBe(true);
  });

  it('serializes overlapping writes without losing a preset', async () => {
    const { fs, store } = env();
    await Promise.all([store.save(preset()), store.save({ ...preset(), name: 'Second' })]);
    expect(JSON.parse(await fs.readText(GRAPH_PRESETS_FILE)).presets).toHaveLength(2);
  });

  it('reports failed writes and permits retrying the same change', async () => {
    const { fs, store } = env();
    await store.load();
    vi.spyOn(fs, 'writeText').mockRejectedValueOnce(new Error('Disk full'));
    await expect(store.setDefault('global', 'builtin:notes')).rejects.toThrow('Disk full');
    expect(store.default('global')).toBeUndefined();
    await store.setDefault('global', 'builtin:notes');
    expect(JSON.parse(await fs.readText(GRAPH_PRESETS_FILE)).defaults.global).toBe('builtin:notes');
  });

  it('defines built-ins without a recency filter', () => {
    const builtins = builtinGraphPresets('global');
    expect(builtins.map((p) => p.name)).toEqual(['Everything', 'Notes only', 'Tags and notes']);
    expect(builtins[0].options).toMatchObject({ existingOnly: false, showOrphans: true, showTags: true, showAttachments: true });
    expect(builtins[1].options).toMatchObject({ existingOnly: true, showOrphans: false, showAttachments: false });
  });

  it('rolls back overlapping failed writes to the last saved state', async () => {
    const { fs, store } = env();
    const saved = await store.save(preset());
    vi.spyOn(fs, 'writeText').mockRejectedValue(new Error('Disk full'));
    const results = await Promise.allSettled([store.save({ ...preset(), name: 'First failure' }), store.save({ ...preset(), name: 'Second failure' })]);
    expect(results.every((r) => r.status === 'rejected')).toBe(true);
    expect(store.list('global').filter((p) => !p.readonly)).toEqual([saved]);
  });
});

describe('preset layout targets', () => {
  it('starts at existing positions and interpolates pins in the worker', async () => {
    const time = vi.spyOn(performance, 'now').mockReturnValue(0);
    const engine = new LayoutEngine(() => {});
    engine.handle({ type: 'pause', paused: true });
    engine.handle({ type: 'graph', version: 1, ids: ['A', 'B'], links: new Uint32Array([0, 1]), seeds: new Float32Array([0, 0, 50, 50]), restorePins: new Float64Array([100, 200, NaN, NaN]), transitionMs: 200 });
    await Promise.resolve();
    expect(engine.sim.x[0]).toBe(0);
    time.mockReturnValue(100);
    engine.step(1);
    expect(engine.sim.x[0]).toBe(50);
    expect(engine.sim.y[0]).toBe(100);
    time.mockReturnValue(200);
    engine.step(1);
    expect(engine.sim.x[0]).toBe(100);
    expect(engine.sim.y[0]).toBe(200);
    engine.handle({ type: 'graph', version: 2, ids: ['A', 'B'], links: new Uint32Array([0, 1]), restorePins: new Float64Array(4).fill(NaN), transitionMs: 0 });
    await Promise.resolve();
    expect(engine.sim.fx[0]).toBeNaN();
    engine.handle({ type: 'dispose' });
    time.mockRestore();
  });

  it('does not animate pinned nodes that already match the target', async () => {
    let restoring = false;
    const engine = new LayoutEngine((tick) => { restoring = !!tick.restoring; });
    engine.handle({ type: 'pause', paused: true });
    engine.handle({ type: 'graph', version: 1, ids: ['A'], links: new Uint32Array(), seeds: new Float32Array([10, 20]), restorePins: new Float64Array([10, 20]), transitionMs: 200 });
    await Promise.resolve();
    expect(restoring).toBe(false);
    expect(engine.sim.fx[0]).toBe(10);
    engine.handle({ type: 'dispose' });
  });

  it('applies targets immediately with reduced motion', async () => {
    const engine = new LayoutEngine(() => {});
    engine.handle({ type: 'pause', paused: true });
    engine.handle({ type: 'graph', version: 1, ids: ['A'], links: new Uint32Array(), restorePins: new Float64Array([10, 20]), transitionMs: 0 });
    await Promise.resolve();
    expect(engine.sim.x[0]).toBe(10);
    expect(engine.sim.fy[0]).toBe(20);
    engine.handle({ type: 'dispose' });
  });
});

