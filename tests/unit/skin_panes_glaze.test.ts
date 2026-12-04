// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';
import { Vault } from '@/core/vault';
import { assignFolderColors, folderColorIndex, GLAZE_COUNT, groupPositions, parsePins, topFolder } from '@/features/skin/panes/glaze';
import { glazeAssignments, glazeOf, glazePins, pinGlaze, PINS_KEY, releaseFolderColors, useFolderColors } from '@/features/skin/panes/folderColorState';

const apps: App[] = [];

async function colorApp(names: string[]): Promise<App> {
  const fs = new MemoryFS('Folder colors');
  const vault = new Vault(fs);
  for (const name of names) await vault.createFolder(name);
  const app = { fs, vault, settings: new SettingsStore(fs) } as unknown as App;
  apps.push(app);
  useFolderColors(app);
  applyLayout(mergeLayout({ folderColor: 'on' }));
  return app;
}

afterEach(async () => {
  applyLayout(defaultLayout());
  for (const app of apps.splice(0)) {
    releaseFolderColors(app);
    app.vault.dispose();
    await app.settings.flush();
  }
  vi.restoreAllMocks();
});

describe('folder glazes', () => {
  it('finds the top-level folder of a path', () => {
    expect(topFolder('Field logs/2026/Night survey.md')).toBe('Field logs');
    expect(topFolder('Index.md')).toBe('');
    expect(topFolder('Pools', true)).toBe('Pools');
    expect(topFolder('/Pools/a.md')).toBe('Pools');
  });

  it('gives a folder and every note inside it the same glaze in 1..9', () => {
    const colors = assignFolderColors(['Drafts', 'Methods']);
    const g = folderColorIndex('Methods', colors, true);
    expect(g).toBeGreaterThanOrEqual(1);
    expect(g).toBeLessThanOrEqual(GLAZE_COUNT);
    expect(folderColorIndex('Methods/Optode calibration.md', colors)).toBe(g);
    expect(folderColorIndex('Methods/deep/nested/note.md', colors)).toBe(g);
  });

  it('leaves root files without a glaze', () => {
    expect(folderColorIndex('Index.md')).toBe(0);
  });

  it('assigns distinct colors to every set of up to nine folders', () => {
    const names = ['Field logs', 'Pools', 'Methods', 'Literature', 'Drafts', 'Daily', 'Station', 'Archive', 'Readings'];
    for (let size = 1; size <= GLAZE_COUNT; size++) {
      const colors = assignFolderColors(names.slice(0, size));
      expect(new Set(Object.values(colors)).size).toBe(size);
      expect(Object.values(colors).sort((a, b) => a - b)).toEqual(Array.from({ length: size }, (_, i) => i + 1));
      expect(assignFolderColors(names.slice(0, size).reverse())).toEqual(colors);
    }
  });

  it('sorts without locale dependence and breaks case ties consistently', () => {
    const names = ['äther', 'Zulu', 'alpha', 'Beta', 'Alpha'];
    const colors = assignFolderColors(names);
    expect(colors).toEqual({ Alpha: 1, alpha: 2, Beta: 3, Zulu: 4, äther: 5 });
    expect(assignFolderColors(names.reverse())).toEqual(colors);
  });

  it('keeps earlier colors when a folder is added after the last sorted name', () => {
    const names = ['Pools', 'Daily', 'Methods'];
    const before = assignFolderColors(names);
    const after = assignFolderColors([...names, 'Station']);
    for (const name of names) expect(after[name]).toBe(before[name]);
    expect(after.Station).toBe(4);
  });

  it('reserves pinned colors before assigning earlier folders', () => {
    expect(assignFolderColors(['A', 'B', 'C', 'D'], { D: 1, B: 3 })).toEqual({ A: 2, B: 3, C: 4, D: 1 });
    expect(assignFolderColors(['A', 'B', 'C'], { B: 2, C: 2 })).toEqual({ A: 1, B: 2, C: 2 });
  });

  it('wraps round-robin after all nine colors are used', () => {
    const names = Array.from({ length: 21 }, (_, i) => `Folder ${String(i).padStart(2, '0')}`);
    const colors = assignFolderColors(names);
    expect(names.map((name) => colors[name])).toEqual(names.map((_, i) => (i % GLAZE_COUNT) + 1));
    const pinned = assignFolderColors(names.slice(0, 12), { 'Folder 11': 2 });
    expect(names.slice(0, 12).map((name) => pinned[name])).toEqual([1, 3, 4, 5, 6, 7, 8, 9, 1, 2, 3, 2]);
  });

  it('honors pins and ignores invalid ones', () => {
    expect(folderColorIndex('Pools/a.md', { Pools: 4 })).toBe(4);
    expect(assignFolderColors(['Pools'], { Pools: 12 })).toEqual({ Pools: 1 });
    expect(parsePins({ Pools: 3, 'a/b': 2, Drafts: 0, Daily: 2.5, Station: '4', Methods: 9 })).toEqual({ Pools: 3, Methods: 9 });
    expect(parsePins(null)).toEqual({});
    expect(parsePins([1, 2])).toEqual({});
  });
});

describe('folder color state', () => {
  it('updates for empty root folders being created and deleted', async () => {
    const app = await colorApp(['Beta', 'Delta']);
    expect(glazeOf('Delta/note.md')).toBe(2);
    await app.vault.createFolder('Alpha');
    expect(glazeAssignments()).toEqual({ Alpha: 1, Beta: 2, Delta: 3 });
    await app.vault.delete('Alpha', 'permanent');
    expect(glazeAssignments()).toEqual({ Beta: 1, Delta: 2 });
    await app.vault.createFolder('Zulu');
    expect(glazeOf('Delta/note.md')).toBe(2);
  });

  it('reassigns renamed folders and keeps pins through renames while disabled', async () => {
    const app = await colorApp(['Alpha', 'Beta', 'Delta']);
    await app.vault.rename('Alpha', 'Zulu');
    expect(glazeAssignments()).toEqual({ Beta: 1, Delta: 2, Zulu: 3 });
    pinGlaze(app, 'Beta', 3);
    applyLayout(defaultLayout());
    await app.vault.rename('Beta', 'Echo');
    expect(glazePins()).toEqual({ Echo: 3 });
    expect(app.settings.data(PINS_KEY, {})).toEqual({ Echo: 3 });
    expect(glazeOf('Echo/note.md')).toBe(0);
    applyLayout(mergeLayout({ folderColor: 'on' }));
    expect(glazeAssignments()).toEqual({ Delta: 1, Echo: 3, Zulu: 2 });
    expect(glazeOf('Echo/note.md')).toBe(3);
  });

  it('updates assignments when pins are changed or cleared through settings', async () => {
    const app = await colorApp(['Alpha', 'Beta']);
    app.settings.setData(PINS_KEY, { Beta: 1 });
    expect(glazeAssignments()).toEqual({ Alpha: 2, Beta: 1 });
    pinGlaze(app, 'Beta', 0);
    expect(glazeAssignments()).toEqual({ Alpha: 1, Beta: 2 });
    expect(glazeOf('Index.md')).toBe(0);
  });

  it('includes parents created implicitly by external file events and reloads', async () => {
    const app = await colorApp(['Beta']);
    const stat = await app.fs.writeText('Alpha/Sub/note.md', 'Synthetic note');
    app.vault.applyExternalChanges([{ type: 'create', path: 'Alpha/Sub/note.md', stat }]);
    expect(glazeAssignments()).toEqual({ Alpha: 1, Beta: 2 });
    await app.fs.mkdir('Delta');
    await app.vault.load();
    expect(glazeAssignments()).toEqual({ Alpha: 1, Beta: 2, Delta: 3 });
  });

  it('handles folders moved into and out of the root', async () => {
    const app = await colorApp(['Alpha', 'Beta']);
    await app.vault.rename('Alpha', 'Beta/Sub');
    expect(glazeAssignments()).toEqual({ Beta: 1 });
    await app.vault.rename('Beta/Sub', 'Delta');
    expect(glazeAssignments()).toEqual({ Beta: 1, Delta: 2 });
  });

  it('reuses the assignment map for row lookups and changes within a folder', async () => {
    const app = await colorApp(['Alpha', 'Beta']);
    const colors = glazeAssignments();
    const children = vi.spyOn(app.vault, 'childrenOf');
    for (let i = 0; i < 100; i++) expect(glazeOf(`Beta/note-${i}.md`)).toBe(2);
    await app.vault.create('Beta/note.md');
    await app.vault.modify('Beta/note.md', 'Synthetic text');
    await app.vault.rename('Beta/note.md', 'Beta/renamed.md');
    await app.vault.createFolder('Beta/Sub');
    await app.vault.delete('Beta/renamed.md', 'permanent');
    app.settings.set('editor', 'lineNumbers', true);
    expect(glazeAssignments()).toBe(colors);
    expect(children).not.toHaveBeenCalled();
  });

  it('detaches the previous vault when another app binds or the skin is released', async () => {
    const previous = await colorApp(['Alpha']);
    const current = await colorApp(['Beta']);
    await previous.vault.createFolder('Delta');
    previous.settings.setData(PINS_KEY, { Alpha: 5 });
    expect(glazeAssignments()).toEqual({ Beta: 1 });
    releaseFolderColors(current);
    await current.vault.createFolder('Echo');
    expect(glazeAssignments()).toEqual({});
  });
});

describe('explorer tile positions', () => {
  const row = (path: string, isFolder = false, expanded = false) => ({ path, isFolder, expanded });

  it('opens a tile at an expanded top-level folder and closes it at its last row', () => {
    const rows = [row('Field logs', true, true), row('Field logs/a.md'), row('Field logs/Sub', true, true), row('Field logs/Sub/b.md'), row('Pools', true, false), row('Index.md')];
    expect(groupPositions(rows)).toEqual(['first', 'middle', 'middle', 'last', null, null]);
  });

  it('draws an empty open folder as a solo tile and a collapsed one as no tile', () => {
    expect(groupPositions([row('Drafts', true, true), row('Pools', true, true), row('Pools/x.md')])).toEqual(['solo', 'first', 'last']);
    expect(groupPositions([row('Drafts', true, false)])).toEqual([null]);
  });

  it('keeps a tile open where the rendered slice cuts it', () => {
    const rows = [row('Pools/a.md'), row('Pools/b.md')];
    expect(groupPositions(rows, true, true)).toEqual(['middle', 'middle']);
    expect(groupPositions(rows, true, false)).toEqual(['middle', 'last']);
    expect(groupPositions([row('Pools', true, true), row('Pools/a.md')], false, true)).toEqual(['first', 'middle']);
  });
});
