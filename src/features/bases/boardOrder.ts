export interface BoardOptions {
  property?: string;
  sort?: 'manual' | 'view';
  size?: 'compact' | 'comfortable';
  cardOrder?: Record<string, string[]>;
  laneOrder?: string[];
  hidden?: string[];
  collapsed?: string[];
  added?: string[];
  limits?: Record<string, number>;
}

export const MAX_ORDER_PATHS = 20_000;
const MAX_ORDER_BYTES = 1024 * 1024;

export const laneKey = (label: string | null) => label === null ? 'empty' : `value:${label}`;

export function orderedCards<T extends { path: string }>(rows: T[], order?: readonly string[]): T[] {
  if (!order?.length) return rows;
  const byPath = new Map(rows.map((row) => [row.path, row]));
  const out: T[] = [];
  for (const path of order) {
    const row = byPath.get(path);
    if (row) {
      out.push(row);
      byPath.delete(path);
    }
  }
  out.push(...byPath.values());
  return out;
}

export type CardPlacement = { lane: string; index: number };

/** The drop index addresses the lane before the moving cards are removed. */
export function placeCards(
  saved: BoardOptions['cardOrder'],
  target: readonly string[],
  moving: readonly string[],
  placement: CardPlacement,
  newPaths?: ReadonlyMap<string, string>,
): BoardOptions['cardOrder'] {
  const lifted = new Set(moving);
  const next = Object.fromEntries(Object.entries(saved ?? {}).flatMap(([lane, paths]) => {
    if (!Array.isArray(paths) || lane === placement.lane) return [];
    const remaining = paths.filter((path) => !lifted.has(path));
    return remaining.length ? [[lane, remaining]] : [];
  }));
  const before = target.slice(0, placement.index).filter((path) => !lifted.has(path));
  const after = target.slice(placement.index).filter((path) => !lifted.has(path));
  const reordered = [...before, ...moving.map((path) => newPaths?.get(path) ?? path), ...after];
  if (reordered.length) next[placement.lane] = reordered;
  return Object.keys(next).length ? next : undefined;
}

export function orderFits(order: BoardOptions['cardOrder']): boolean {
  let count = 0;
  for (const paths of Object.values(order ?? {})) {
    count += paths.length;
    if (count > MAX_ORDER_PATHS) return false;
  }
  return new TextEncoder().encode(JSON.stringify(order ?? {})).length <= MAX_ORDER_BYTES;
}

export function mapOrderPaths(order: BoardOptions['cardOrder'], map: (path: string) => string | null): BoardOptions['cardOrder'] {
  if (!order) return order;
  let changed = false;
  const next: Record<string, string[]> = {};
  for (const [lane, paths] of Object.entries(order)) {
    if (!Array.isArray(paths)) {
      changed = true;
      continue;
    }
    const mapped = new Set<string>();
    for (const path of paths) {
      const nextPath = typeof path === 'string' ? map(path) : null;
      if (nextPath !== path || (nextPath && mapped.has(nextPath))) changed = true;
      if (nextPath) mapped.add(nextPath);
    }
    if (mapped.size) next[lane] = [...mapped];
  }
  return changed ? (Object.keys(next).length ? next : undefined) : order;
}

export function renameLane(options: BoardOptions, from: string, to: string, oldLabel: string, newLabel: string): BoardOptions {
  const replace = (keys?: string[]) => keys && [...new Set(keys.map((key) => key === from ? to : key))];
  const cardOrder = options.cardOrder && { ...options.cardOrder };
  if (cardOrder?.[from]) {
    cardOrder[to] = [...new Set([...(cardOrder[to] ?? []), ...cardOrder[from]])];
    delete cardOrder[from];
  }
  const limits = options.limits && { ...options.limits };
  if (limits?.[from] !== undefined) {
    limits[to] = limits[from];
    delete limits[from];
  }
  return {
    ...options, cardOrder, limits,
    laneOrder: replace(options.laneOrder), hidden: replace(options.hidden), collapsed: replace(options.collapsed),
    added: [...new Set([...(options.added ?? []).filter((label) => label !== oldLabel), newLabel])],
  };
}
