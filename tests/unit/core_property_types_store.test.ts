import { describe, expect, it } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { propertyTypes, TYPES_FILE } from '@/core/metadata/propertyTypes';
import { typesStore } from '@/features/panes/properties/typesStore';

function fakeApp(files: Record<string, string> = {}): { app: App; fs: MemoryFS; notices: string[] } {
  const fs = new MemoryFS('Types', files);
  const notices: string[] = [];
  const app = { fs, ui: { notice: (m: string) => notices.push(m) } } as unknown as App;
  return { app, fs, notices };
}

describe('shared property type store', () => {
  it('loads existing assignments case-insensitively and keeps other keys', async () => {
    const { app, fs } = fakeApp({ [TYPES_FILE]: JSON.stringify({ types: { Year: 'number' }, extra: 1 }) });
    const store = propertyTypes(app);
    await store.loaded;
    expect(store.get('YEAR')).toBe('number');
    await store.set('due', 'date');
    const saved = JSON.parse(await fs.readText(TYPES_FILE));
    expect(saved).toEqual({ extra: 1, types: { year: 'number', due: 'date' } });
  });

  it('is one store per App, so the pane and the editor widget see each other', async () => {
    const { app } = fakeApp();
    const pane = typesStore(app);
    const widget = propertyTypes(app);
    expect(propertyTypes(app)).toBe(widget);
    const seen: Record<string, string>[] = [];
    widget.subscribe((t) => seen.push(t));

    await pane.setType('Rating', 'number');
    expect(widget.get('rating')).toBe('number');
    expect(seen.at(-1)).toEqual({ rating: 'number' });

    await widget.set('rating', 'text');
    expect(pane.overrides()).toEqual({ rating: 'text' });

    await pane.renameType('rating', 'score');
    expect(widget.get('rating')).toBeUndefined();
    expect(widget.get('Score')).toBe('text');
  });

  it('persists to .tessera/types.json for the next session', async () => {
    const first = fakeApp();
    await propertyTypes(first.app).set('done', 'checkbox');
    const text = await first.fs.readText(TYPES_FILE);
    const second = fakeApp({ [TYPES_FILE]: text });
    const store = propertyTypes(second.app);
    await store.loaded;
    expect(store.get('done')).toBe('checkbox');
  });

  it('keeps stores of different vaults apart and survives pane teardown', async () => {
    const a = fakeApp();
    const b = fakeApp();
    typesStore(a.app).dispose();
    await propertyTypes(a.app).set('x', 'number');
    expect(propertyTypes(a.app).get('x')).toBe('number');
    expect(propertyTypes(b.app).get('x')).toBeUndefined();
  });

  it('applies quick successive writes in order and clears with null', async () => {
    const { app, fs } = fakeApp();
    const store = propertyTypes(app);
    void store.set('a', 'number');
    void store.set('a', 'date');
    await store.set('b', 'text');
    expect(store.overrides()).toEqual({ a: 'date', b: 'text' });
    await store.set('a', null);
    expect(JSON.parse(await fs.readText(TYPES_FILE)).types).toEqual({ b: 'text' });
  });

  it('ignores unknown type ids in get but keeps them in the file', async () => {
    const { app, fs } = fakeApp({ [TYPES_FILE]: JSON.stringify({ types: { odd: 'future-type' } }) });
    const store = propertyTypes(app);
    await store.loaded;
    expect(store.get('odd')).toBeUndefined();
    await store.set('n', 'number');
    expect(JSON.parse(await fs.readText(TYPES_FILE)).types.odd).toBe('future-type');
  });
});

describe('Bases reads assigned property types', () => {
  it('prefers the shared assignment over the inferred type', async () => {
    const { createVaultSource } = await import('@/features/bases/vaultSource');
    const { app } = fakeApp({ [TYPES_FILE]: JSON.stringify({ types: { due: 'date' } }) });
    const inferred = new Map([['due', { type: 'text' }], ['rating', { type: 'number' }]]);
    Object.assign(app, { vault: { files: () => [], get: () => undefined }, metadata: { propertyNames: () => inferred } });
    await propertyTypes(app).loaded;
    const source = createVaultSource(app);
    expect(source.propertyType?.('Due')).toBe('date');
    expect(source.propertyType?.('rating')).toBe('number');
  });
});
