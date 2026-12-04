export const GLAZE_COUNT = 9;

/** User choices keyed by top-level folder name: 1..9. */
export type GlazePins = Readonly<Record<string, number>>;

/** The top-level folder of a vault path, or '' for a file at the vault root. */
export function topFolder(path: string, isFolder = false): string {
  const p = path.replace(/^\/+/, '');
  const i = p.indexOf('/');
  if (i >= 0) return p.slice(0, i);
  return isFolder ? p : '';
}

export function assignFolderColors(names: Iterable<string>, pins: GlazePins = {}): GlazePins {
  const sorted = [...new Set(names)].sort((a, b) => {
    const lowerA = a.toLowerCase();
    const lowerB = b.toLowerCase();
    return lowerA < lowerB ? -1 : lowerA > lowerB ? 1 : a < b ? -1 : a > b ? 1 : 0;
  });
  const colors: Record<string, number> = Object.create(null);
  const used = new Set<number>();
  for (const name of sorted) {
    const pin = pins[name];
    if (Number.isInteger(pin) && pin >= 1 && pin <= GLAZE_COUNT) {
      colors[name] = pin;
      used.add(pin);
    }
  }
  let wrap = 1;
  for (const name of sorted) {
    if (colors[name]) continue;
    let color = 1;
    while (used.has(color) && color <= GLAZE_COUNT) color++;
    if (color > GLAZE_COUNT) {
      color = wrap;
      wrap = (wrap % GLAZE_COUNT) + 1;
    }
    colors[name] = color;
    used.add(color);
  }
  return colors;
}

/** Accepts the cached assignments so rendering a row never sorts the folder list. */
export function folderColorIndex(path: string, colors: GlazePins = {}, isFolder = false): number {
  const top = topFolder(path, isFolder);
  if (!top) return 0;
  const color = colors[top];
  return Number.isInteger(color) && color >= 1 && color <= GLAZE_COUNT ? color : 1;
}

/** Reads pins from saved settings: unknown keys and out-of-range values are dropped. */
export function parsePins(raw: unknown): Record<string, number> {
  const out: Record<string, number> = Object.create(null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k && !k.includes('/') && typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= GLAZE_COUNT) out[k] = v;
  }
  return out;
}

/** Position of an explorer row inside its folder's tile, for drawing the tile row by row. */
export type GroupPos = 'first' | 'middle' | 'last' | 'solo';

/**
 * Tile positions for consecutive rendered rows. `rows` are in display order; a row belongs to a
 * tile when its top-level folder is expanded. The tile opens at the folder's own row and closes at
 * the last row inside it. A virtual list renders a slice: `before` and `after` say whether rows
 * precede the first or follow the last one given, so a tile cut by the slice stays open there.
 */
export function groupPositions(rows: readonly { path: string; isFolder: boolean; expanded: boolean }[], before = false, after = false): (GroupPos | null)[] {
  const out: (GroupPos | null)[] = new Array(rows.length).fill(null);
  const tileOf = (r: { path: string; isFolder: boolean; expanded: boolean }): string => {
    const top = topFolder(r.path, r.isFolder);
    if (!top) return '';
    if (r.path === top) return r.isFolder && r.expanded ? top : '';
    return top;
  };
  const tiles = rows.map(tileOf);
  for (let i = 0; i < rows.length; i++) {
    const t = tiles[i];
    if (!t) continue;
    const prev = i > 0 ? tiles[i - 1] === t : before && rows[i].path !== t;
    const next = i + 1 < rows.length ? tiles[i + 1] === t : after;
    out[i] = prev ? (next ? 'middle' : 'last') : next ? 'first' : 'solo';
  }
  return out;
}
