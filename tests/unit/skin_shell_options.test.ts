// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'solid-js/web';
import { assignFolderColors, GLAZE_COUNT } from '@/features/skin/panes/glaze';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';
import type { App } from '@/core/app';
import { watchModule } from '@/features/skin/shell/index';
import { collectLegends } from '@/features/skin/shell/keyLegends';
import { cursorFigures, formatSaveAge, LatencyRing, saveAgeRefreshMs, sparkHeights, vaultFigures } from '@/features/skin/shell/readoutModel';
import { mosaicTiles, MAX_TILES, pruneVaultSummaries, readVaultSummary, summarizeNotes } from '@/features/skin/shell/vaultMosaic';
import { SuggestRow } from '@/features/core/suggestRows';

const DAY = 86_400_000;

afterEach(() => {
  applyLayout(defaultLayout());
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('watchModule', () => {
  const app = {} as App;
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('installs on a non-default value and removes on the default', async () => {
    const stop = vi.fn();
    const install = vi.fn(() => stop);
    const off = watchModule(app, 'focusTile', async () => install);
    expect(install).not.toHaveBeenCalled();
    applyLayout(mergeLayout({ focusTile: 'on' }));
    await flush();
    expect(install).toHaveBeenCalledWith(app, 'on');
    applyLayout(defaultLayout());
    expect(stop).toHaveBeenCalledTimes(1);
    off();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('does not install when the option turns off before the import resolves', async () => {
    const install = vi.fn(() => () => {});
    let resolve!: (v: typeof install) => void;
    const off = watchModule(app, 'statusBar', () => new Promise((r) => (resolve = r)));
    applyLayout(mergeLayout({ statusBar: 'readout' }));
    applyLayout(defaultLayout());
    resolve(install);
    await flush();
    expect(install).not.toHaveBeenCalled();
    off();
  });

  it('does not install after dispose', async () => {
    const install = vi.fn(() => () => {});
    applyLayout(mergeLayout({ keyLegends: 'on' }));
    let resolve!: (v: typeof install) => void;
    const off = watchModule(app, 'keyLegends', () => new Promise((r) => (resolve = r)));
    off();
    resolve(install);
    await flush();
    expect(install).not.toHaveBeenCalled();
  });
});

describe('readout model', () => {
  it('keeps the newest samples of a ring in order', () => {
    const r = new LatencyRing(4);
    expect(r.latest()).toBeNull();
    for (let i = 1; i <= 6; i++) r.push(i);
    expect(r.length).toBe(4);
    expect(r.last(10)).toEqual([3, 4, 5, 6]);
    expect(r.last(2)).toEqual([5, 6]);
    expect(r.latest()).toBe(6);
  });

  it('formats the save age and slows its refresh as it grows', () => {
    expect(formatSaveAge(800)).toEqual({ figure: '0.8', unit: 's' });
    expect(formatSaveAge(42_000)).toEqual({ figure: '42', unit: 's' });
    expect(formatSaveAge(5 * 60_000)).toEqual({ figure: '5', unit: 'min' });
    expect(formatSaveAge(3 * 3600_000)).toEqual({ figure: '3', unit: 'h' });
    expect(saveAgeRefreshMs(500)).toBe(250);
    expect(saveAgeRefreshMs(30_000)).toBe(1000);
    expect(saveAgeRefreshMs(600_000)).toBe(30_000);
  });

  it('scales the sparkline to its tallest sample', () => {
    expect(sparkHeights([2, 4, 8])).toEqual([25, 50, 100]);
    expect(sparkHeights([])).toEqual([]);
  });

  it('reports one-based line and column and the total selected', () => {
    const lines = [{ number: 1, from: 0 }, { number: 2, from: 10 }];
    const state = {
      selection: { main: { head: 14 }, ranges: [{ from: 12, to: 14 }, { from: 0, to: 3 }] },
      doc: { lineAt: (pos: number) => (pos >= 10 ? lines[1] : lines[0]) },
    };
    expect(cursorFigures(state)).toEqual({ line: 2, col: 5, selected: 5 });
  });
});

describe('key legends', () => {
  it('omits ribbon buttons clipped by the scroll zone and includes pinned controls', () => {
    document.body.innerHTML = '<div class="ws-ribbon-items"><button data-command="visible">V</button><button data-command="clipped">C</button></div><button data-command="pinned">P</button>';
    for (const el of document.querySelectorAll('*')) (el as HTMLElement).getBoundingClientRect = () => ({ left: 0, top: 40, right: 48, bottom: 80, width: 48, height: 40 }) as DOMRect;
    document.querySelector<HTMLElement>('[data-command="clipped"]')!.getBoundingClientRect = () => ({ left: 0, top: 70, right: 48, bottom: 110, width: 48, height: 40 }) as DOMRect;
    expect(collectLegends(document, (id) => id).map((l) => l.label)).toEqual(['visible', 'pinned']);
  });

  it('maps shell controls to bound commands and skips unbound or hidden ones', () => {
    document.body.innerHTML = `
      <div class="ws-group is-active"><div class="ws-tabs"><div class="ws-tab">A</div><div class="ws-tab">B</div></div>
        <button class="ws-tab-new">+</button></div>
      <div class="ws-pane-tabs"><button data-pane="search">S</button><button data-pane="nothing">N</button></div>
      <aside class="ws-sidebar is-right is-collapsed"><button class="ws-sidebar-collapse">x</button></aside>
      <button data-command="custom:thing">C</button>`;
    for (const el of document.querySelectorAll('*')) (el as HTMLElement).getBoundingClientRect = () => ({ left: 10, top: 10, right: 30, bottom: 30, width: 20, height: 20 }) as DOMRect;
    const keys: Record<string, string> = { 'workspace:new-tab': '⌘T', 'global-search:open': '⇧⌘F', 'workspace:goto-tab-2': '⌃2', 'custom:thing': '⌘J', 'app:toggle-right-sidebar': '⌥⌘B' };
    const labels = collectLegends(document, (id) => keys[id]).map((l) => l.label).sort();
    expect(labels).toEqual(['⇧⌘F', '⌃2', '⌘J', '⌘T'].sort());
  });
});

describe('vault mosaic summary', () => {
  const now = 1_000 * DAY;
  const notes = [
    { path: 'Top.md', mtime: now - DAY },
    { path: 'b/One.md', mtime: now - 2 * DAY },
    { path: 'b/Two.md', mtime: now - 20 * DAY },
    { path: 'a/Old.md', mtime: now - 90 * DAY },
  ];

  it('counts notes per top-level group in recency buckets, root first, names dropped', () => {
    const s = summarizeNotes(notes, now);
    expect(s).toEqual({ v: 2, at: now, total: 4, groups: [[1, 0, 0, 0], [0, 0, 1, 1], [1, 1, 0, 2]] });
    expect(JSON.stringify(s)).not.toMatch(/One|Top|"a"|"b"/);
  });

  it('gives each folder the explorer glaze: first folder 1, note-free folders and pins counted, root 0', () => {
    const mixed = [
      { path: 'Root.md', mtime: now },
      { path: 'beta/B.md', mtime: now },
      { path: 'Alpha/A.md', mtime: now },
    ];
    // No folder list: assigned among the folders that hold notes, in the explorer's case-insensitive order.
    const plain = summarizeNotes(mixed, now);
    expect(plain.groups.map((g) => g[3])).toEqual([0, 1, 2]);
    expect(mosaicTiles(plain).map((t) => t.glaze)).toEqual([0, 1, 2]);
    // An empty folder "Aaa" sorts first and takes glaze 1; pinning beta to 1 pushes Alpha to 2.
    const colors = assignFolderColors(['Aaa', 'Alpha', 'beta']);
    expect(summarizeNotes(mixed, now, colors).groups.map((g) => g[3])).toEqual([0, 2, 3]);
    expect(summarizeNotes(mixed, now, assignFolderColors(['Alpha', 'beta'], { beta: 1 })).groups.map((g) => g[3])).toEqual([0, 2, 1]);
    expect(JSON.stringify(summarizeNotes(mixed, now, colors))).not.toMatch(/Alpha|beta|Aaa/);
  });

  it('keeps the thumbnail palette in startMosaic.css equal to the explorer glazes in panes.css', () => {
    const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
    const panes = read('src/features/skin/panes/panes.css');
    const mosaic = read('src/features/skin/shell/startMosaic.css');
    for (let n = 1; n <= GLAZE_COUNT; n++) {
      const explorer = new RegExp(`--glaze-${n}: ([^;]+);`).exec(panes)?.[1];
      expect(explorer, `--glaze-${n}`).toBeTruthy();
      expect(new RegExp(`--mosaic-glaze-${n}: ([^;]+);`).exec(mosaic)?.[1]).toBe(explorer);
      expect(mosaic).toContain(`i[data-g='${n}'] { background: var(--mosaic-glaze-${n}); }`);
    }
  });

  it('caps the tiles and keeps every group visible', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({ path: `big/${i}.md`, mtime: now }));
    const tiles = mosaicTiles(summarizeNotes([...many, { path: 'small/x.md', mtime: now - 100 * DAY }], now));
    expect(tiles.length).toBeLessThanOrEqual(MAX_TILES);
    expect(tiles.some((t) => t.glaze === 2 && t.age === 2)).toBe(true);
  });

  it('reads back valid summaries, rejects malformed ones and prunes removed vaults', () => {
    localStorage.setItem('tessera:vault-mosaic:keep', JSON.stringify(summarizeNotes(notes, now)));
    localStorage.setItem('tessera:vault-mosaic:gone', JSON.stringify(summarizeNotes(notes, now)));
    localStorage.setItem('tessera:vault-mosaic:bad', JSON.stringify({ v: 2, total: 1, groups: [['x']] }));
    localStorage.setItem('unrelated', '1');
    expect(readVaultSummary('keep')?.total).toBe(4);
    expect(readVaultSummary('bad')).toBeNull();
    pruneVaultSummaries(['keep', 'bad']);
    expect(readVaultSummary('gone')).toBeNull();
    expect(localStorage.getItem('unrelated')).toBe('1');
    expect(readVaultSummary('keep')).not.toBeNull();
  });

  it('rejects hostile or malformed summaries and never draws past the cap', () => {
    const put = (v: unknown) => localStorage.setItem('tessera:vault-mosaic:x', JSON.stringify(v));
    put({ v: 2, at: 0, total: 1, groups: [[1_000_000_000, 0, 0, 1]] });
    expect(readVaultSummary('x')).toBeNull();
    for (const bad of [
      { v: 2, at: 0, total: 3, groups: [[1, 1, 0, 1]] },
      { v: 2, at: 0, total: 1, groups: [[1.5, 0, 0, 1]] },
      { v: 2, at: 0, total: 1, groups: [[-1, 2, 0, 1]] },
      { v: 2, at: 0, total: 0, groups: Array.from({ length: 501 }, () => [0, 0, 0, 0]) },
      { v: 2, at: 'now', total: 1, groups: [[1, 0, 0, 1]] },
      { v: 2, at: 0, total: 1, groups: [[1, 0, 0, 10]] },
      { v: 2, at: 0, total: 1, groups: [[1, 0, 0]] },
      { v: 1, at: 0, total: 1, groups: [[1, 0, 0]] },
      [1, 2, 3],
      'x',
    ]) {
      put(bad);
      expect(readVaultSummary('x'), JSON.stringify(bad).slice(0, 60)).toBeNull();
    }
    localStorage.setItem('tessera:vault-mosaic:x', '{not json');
    expect(readVaultSummary('x')).toBeNull();
    // Even a summary built in memory with huge counts yields at most MAX_TILES tiles.
    const tiles = mosaicTiles({ v: 2, at: 0, total: 1, groups: [[1_000_000_000, 0, 0, 1], [5, 5, 5, 2]] });
    expect(tiles.length).toBeLessThanOrEqual(MAX_TILES);
    expect(mosaicTiles({ v: 2, at: 0, total: 2, groups: [[1, 1, 0, 1]] }, 1e9).length).toBe(2);
  });
});

describe('readout vault figures', () => {
  it('counts unique directed links between distinct vault notes', () => {
    const links = new Map([
      ['a.md', new Map([['b.md', 4], ['c.md', 2], ['a.md', 1], ['image.png', 3], ['missing.md', 1]])],
      ['b.md', new Map([['a.md', 2]])],
      ['removed.md', new Map([['a.md', 1]])],
    ]);
    expect(vaultFigures(['a.md', 'b.md', 'c.md'], links)).toEqual({ notes: 3, links: 3 });
    expect(vaultFigures([], links)).toEqual({ notes: 0, links: 0 });
    expect(vaultFigures(['c.md'], links)).toEqual({ notes: 1, links: 0 });
  });
});

describe('command category prefixes', () => {
  it('preserves the title and fuzzy matches across the category boundary', () => {
    const host = document.createElement('div');
    const dispose = render(() => SuggestRow({ title: 'Editor: Toggle bold', category: true, ranges: [[0, 2], [6, 10], [15, 19]] }), host);
    expect(host.querySelector('.sg-row-title')?.textContent).toBe('Editor: Toggle bold');
    expect(host.querySelector('.sg-row-category')?.textContent).toBe('Editor: ');
    expect([...host.querySelectorAll('mark')].map((el) => el.textContent).join('')).toBe('Ed: Tobold');
    dispose();
  });

  it('leaves uncategorized commands and other picker titles alone', () => {
    for (const props of [{ title: 'Open command palette', category: true }, { title: 'Notes: Monday' }]) {
      const host = document.createElement('div');
      const dispose = render(() => SuggestRow(props), host);
      expect(host.querySelector('.sg-row-category')).toBeNull();
      expect(host.querySelector('.sg-row-title')?.textContent).toBe(props.title);
      dispose();
    }
  });
});
