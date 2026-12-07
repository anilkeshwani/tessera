import type { App } from '@/core/app';
import { getVaultHost } from '@/platform/host';
import { assignFolderColors, GLAZE_COUNT, parsePins, type GlazePins } from '@/features/skin/panes/glaze';

/**
 * Per-vault summary for the mosaic start screen, which shows before any vault is open. It holds
 * numbers only: notes per top-level folder split into recency buckets, plus the folder's glaze
 * (the explorer's folder color, pins included). No note or folder name is stored, because the start
 * screen is visible before a vault is chosen.
 */
export interface VaultSummary {
  v: 2;
  /** When the summary was written, ms since epoch. */
  at: number;
  /** Notes in the vault. */
  total: number;
  /** One entry per top-level group, root notes first: [this week, this month, older] counts, then the glaze 1..9 (0 for root notes, which the explorer leaves uncolored). */
  groups: [number, number, number, number][];
}

const KEY = 'tessera:vault-mosaic:';
const DAY = 86_400_000;
/** The most tiles a vault draws; larger vaults are drawn to scale. */
export const MAX_TILES = 240;
/** Bounds on a stored summary; anything larger is treated as corrupt. */
const MAX_GROUPS = 500;
const MAX_NOTES = 10_000_000;

/** The key of the pinned folder colors in per-vault settings; the same as `PINS_KEY` in panes/folderColorState.ts, which this file cannot import without loading the panes stylesheet. */
const PINS_KEY = 'folder-colors';

/**
 * `colors` maps every top-level folder of the vault (empty ones too, since the explorer counts them)
 * to its glaze, as `assignFolderColors` computes it. Without it the folders that hold notes are
 * assigned on their own, which matches the explorer unless the vault has note-free folders or pins.
 */
export function summarizeNotes(notes: Iterable<{ path: string; mtime: number }>, now = Date.now(), colors?: GlazePins): VaultSummary {
  const byGroup = new Map<string, [number, number, number]>();
  let total = 0;
  for (const n of notes) {
    total++;
    const slash = n.path.indexOf('/');
    // Root notes sort before every folder name.
    const group = slash < 0 ? '' : n.path.slice(0, slash);
    let g = byGroup.get(group);
    if (!g) byGroup.set(group, (g = [0, 0, 0]));
    const age = now - n.mtime;
    g[age < 7 * DAY ? 0 : age < 30 * DAY ? 1 : 2]++;
  }
  const glazes = colors ?? assignFolderColors([...byGroup.keys()].filter((k) => k !== ''));
  const groups = [...byGroup.keys()]
    .sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)))
    .map((k): [number, number, number, number] => [...byGroup.get(k)!, k === '' ? 0 : (glazes[k] ?? 1)]);
  return { v: 2, at: now, total, groups };
}

export interface Tile {
  /** Glaze 1..9 of the note's top-level folder, 0 for a root note. */
  glaze: number;
  /** 0 this week (brightest), 1 this month, 2 older. */
  age: 0 | 1 | 2;
}

/**
 * The tiles to draw, at most `max`: each group keeps its share of the vault and at least one tile,
 * and within a group recent notes come first.
 */
export function mosaicTiles(s: VaultSummary, max = MAX_TILES): Tile[] {
  // The summary comes from storage, so the caps here do not trust its numbers.
  const limit = Math.max(0, Math.min(Math.floor(max), MAX_TILES));
  const groups = s.groups.slice(0, MAX_GROUPS);
  const sizes = groups.map((g) => g[0] + g[1] + g[2]);
  const total = sizes.reduce((a, b) => a + b, 0);
  const nonEmpty = sizes.filter((n) => n > 0).length;
  // Over the cap, every group gets one tile plus its share of what is left, so the sum stays within the limit.
  const scale = total > limit ? Math.max(0, limit - nonEmpty) / total : 1;
  const out: Tile[] = [];
  for (let group = 0; group < groups.length && out.length < limit; group++) {
    const buckets = groups[group];
    const n = sizes[group];
    if (!n) continue;
    const k = Math.min(scale === 1 ? n : 1 + Math.floor(n * scale), limit - out.length);
    for (let i = 0; i < k; i++) {
      // Position within the group, mapped back to the bucket it falls in at full size.
      const at = ((i + 0.5) / k) * n;
      const age = at < buckets[0] ? 0 : at < buckets[0] + buckets[1] ? 1 : 2;
      out.push({ glaze: buckets[3], age });
    }
  }
  return out;
}

/** Width over height of the thumbnail frame (startMosaic.css), which the grid shape follows. */
export const MOSAIC_FRAME_ASPECT = 5 / 3;

/** Columns and rows for `n` tiles so the grid is about the frame's shape and fills it. */
export function mosaicGrid(n: number, aspect = MOSAIC_FRAME_ASPECT): { columns: number; rows: number } {
  const count = Math.max(1, Math.floor(n));
  const columns = Math.min(count, Math.max(1, Math.round(Math.sqrt(count * aspect))));
  return { columns, rows: Math.ceil(count / columns) };
}

const isCount = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0 && (x as number) <= MAX_NOTES;

/** A stored summary, or null when anything in it is out of shape or out of range. The total is recomputed. */
export function readVaultSummary(id: string, store: Storage = localStorage): VaultSummary | null {
  try {
    const raw = JSON.parse(store.getItem(KEY + id) ?? 'null') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (r.v !== 2 || !Array.isArray(r.groups) || r.groups.length > MAX_GROUPS || !Number.isSafeInteger(r.at)) return null;
    const groups: [number, number, number, number][] = [];
    for (const g of r.groups as unknown[]) {
      if (!Array.isArray(g) || g.length !== 4 || !g.every(isCount) || g[3] > GLAZE_COUNT) return null;
      groups.push([g[0], g[1], g[2], g[3]]);
    }
    const total = groups.reduce((a, g) => a + g[0] + g[1] + g[2], 0);
    if (total > MAX_NOTES || r.total !== total) return null;
    return { v: 2, at: r.at as number, total, groups };
  } catch {
    return null;
  }
}

/** Drops summaries of vaults no longer in the start screen's list. */
export function pruneVaultSummaries(keep: readonly string[], store: Storage = localStorage): void {
  const live = new Set(keep);
  for (let i = store.length - 1; i >= 0; i--) {
    const k = store.key(i);
    if (k?.startsWith(KEY) && !live.has(k.slice(KEY.length))) store.removeItem(k);
  }
}

/** Any start screen layout that shows note counts, inside an open vault: writes the summary soon after opening, every five minutes and on close. */
export function installVaultSummaryWriter(app: App, value: string, id: string | null): () => void {
  if (value === 'standard' || !id) return () => {};
  const write = () => {
    const notes = app.vault.files().filter((f) => f.ext === 'md').map((f) => ({ path: f.path, mtime: f.stat.mtime }));
    try {
      const folders = app.vault.childrenOf('').filter((e) => e.isFolder).map((e) => e.path);
      const pins = parsePins(app.settings.data(PINS_KEY, {}));
      localStorage.setItem(KEY + id, JSON.stringify(summarizeNotes(notes, Date.now(), assignFolderColors(folders, pins))));
    } catch {
      // Storage full or blocked: the start screen falls back to the plain list.
    }
  };
  const first = setTimeout(write, 5000);
  const every = setInterval(write, 5 * 60_000);
  return () => {
    clearTimeout(first);
    clearInterval(every);
    write();
  };
}

const countLabel = (n: number) => `${n.toLocaleString('en')} ${n === 1 ? 'note' : 'notes'}`;

/**
 * Adds what the stored summaries know to each listed vault's row on the start screen, and keeps
 * doing so as the list changes: the note count in every layout, and in the mosaic layout a grid of
 * tiles. Called from StartScreen whenever a start screen layout is on.
 */
export function decorateStartScreen(panel: HTMLElement, layout: string = 'mosaic'): () => void {
  const draw = () => {
    for (const row of panel.querySelectorAll<HTMLElement>('.start-vault[data-vault]')) {
      if (row.dataset.decorated) continue;
      row.dataset.decorated = '1';
      const s = readVaultSummary(row.dataset.vault!);
      if (layout === 'mosaic') {
        const grid = document.createElement('span');
        grid.className = 'start-mosaic';
        grid.setAttribute('aria-hidden', 'true');
        if (s?.total) {
          const tiles = mosaicTiles(s);
          const { columns, rows } = mosaicGrid(tiles.length);
          grid.style.setProperty('--mosaic-columns', String(columns));
          grid.style.setProperty('--mosaic-rows', String(rows));
          for (const t of tiles) {
            const i = document.createElement('i');
            i.dataset.g = String(t.glaze);
            grid.append(i);
          }
        } else if (s) {
          grid.dataset.empty = '';
          grid.style.setProperty('--mosaic-columns', '1');
          grid.style.setProperty('--mosaic-rows', '1');
          grid.append(document.createElement('i'));
        }
        row.prepend(grid);
      }
      if (s) {
        row.dataset.notes = String(s.total);
        const count = document.createElement('span');
        count.className = 'start-vault-count';
        count.textContent = s.total || layout !== 'mosaic' ? countLabel(s.total) : 'Empty';
        row.querySelector('.start-vault-text')?.append(count);
      }
    }
  };
  const prune = () =>
    void getVaultHost()
      .list()
      .then((vs) => pruneVaultSummaries(vs.map((v) => v.id)))
      .catch(() => {});
  draw();
  prune();
  const mo = new MutationObserver((records) => {
    if (!panel.isConnected) return mo.disconnect();
    draw();
    // A vault removed from the list takes its summary with it.
    if (records.some((r) => [...r.removedNodes].some((n) => n instanceof HTMLElement && n.matches('.start-vault')))) prune();
  });
  mo.observe(panel, { childList: true, subtree: true });
  return () => {
    mo.disconnect();
    for (const el of panel.querySelectorAll('.start-mosaic, .start-vault-count')) el.remove();
    for (const row of panel.querySelectorAll<HTMLElement>('.start-vault[data-decorated]')) {
      delete row.dataset.decorated;
      delete row.dataset.notes;
    }
  };
}
