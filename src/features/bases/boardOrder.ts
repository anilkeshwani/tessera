export interface BoardOptions {
  property?: string;
  sort?: 'manual' | 'view';
  size?: 'compact' | 'comfortable';
  cardOrder?: Record<string, LaneOrder>;
  laneOrder?: string[];
  hidden?: string[];
  collapsed?: string[];
  added?: string[];
  limits?: Record<string, number>;
}

type Move = { paths: string[]; before?: string; after?: string };
type LaneOrder = string[] | { prefix?: string[]; moves: Move[] };

export const MAX_ORDER_PATHS = 512;
const MAX_ORDER_BYTES = 64 * 1024;

export const laneKey = (label: string | null) => label === null ? 'empty' : `value:${label}`;

function orderParts(order?: LaneOrder) {
  if (Array.isArray(order)) return { prefix: order, moves: [] as Move[] };
  return {
    prefix: Array.isArray(order?.prefix) ? order.prefix : [],
    moves: Array.isArray(order?.moves) ? order.moves.filter((move) => Array.isArray(move?.paths)) : [],
  };
}

export function orderedCards<T extends { path: string }>(rows: T[], order?: LaneOrder): T[] {
  if (!order) return rows;
  const { prefix, moves } = orderParts(order);
  let ordered = rows;
  if (prefix.length) {
    const byPath = new Map(rows.map((row) => [row.path, row]));
    ordered = [];
    for (const path of prefix) {
      const row = byPath.get(path);
      if (!row) continue;
      ordered.push(row);
      byPath.delete(path);
    }
    for (const row of byPath.values()) ordered.push(row);
  }
  if (!moves.length) return ordered;

  // A linked index keeps replay linear even when many moves target the same long lane.
  const slots = new Map(ordered.map((row, i) => [row.path, i]));
  const tail = ordered.length;
  const next = Int32Array.from({ length: tail + 1 }, (_, i) => (i + 1) % (tail + 1));
  const prev = Int32Array.from({ length: tail + 1 }, (_, i) => (i + tail) % (tail + 1));
  for (const move of moves) {
    const previous = slots.get(move.after ?? '');
    let anchor = slots.get(move.before ?? '') ?? tail;
    if (previous !== undefined) {
      const moving = new Set(move.paths);
      anchor = next[previous];
      while (anchor !== tail && moving.has(ordered[anchor].path)) anchor = next[anchor];
    }
    for (const path of move.paths) {
      const i = slots.get(path);
      if (i === undefined || i === anchor) continue;
      next[prev[i]] = next[i];
      prev[next[i]] = prev[i];
      next[prev[anchor]] = i;
      prev[i] = prev[anchor];
      next[i] = anchor;
      prev[anchor] = i;
    }
  }
  const result: T[] = [];
  for (let i = next[tail]; i !== tail; i = next[i]) result.push(ordered[i]);
  return result;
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
  const paths = moving.map((path) => newPaths?.get(path) ?? path);
  let offset = placement.index;
  while (offset < target.length && lifted.has(target[offset])) offset++;
  const before = target[offset];
  const left = target.slice(0, offset).filter((path) => !lifted.has(path));
  const after = before ? undefined : left.at(-1);
  const reordered = [...left, ...paths, ...target.slice(offset).filter((path) => !lifted.has(path))];
  if (reordered.length === target.length && reordered.every((path, i) => path === target[i])) return saved;
  const { prefix, moves } = orderParts(saved?.[placement.lane]);
  // Repeating the same move at the end can replace its previous record.
  const previous = moves.at(-1);
  const keep = previous?.paths.length === paths.length && previous.paths.every((path, i) => path === paths[i]) ? moves.slice(0, -1) : moves;
  return { ...saved, [placement.lane]: { ...(prefix.length ? { prefix } : {}), moves: [...keep, { paths, ...(before ? { before } : {}), ...(after ? { after } : {}) }] } };
}

export function orderFits(order: BoardOptions['cardOrder']): boolean {
  let count = 0;
  const all = Object.entries(order ?? {}).flatMap(([lane, stored]) => {
    const { moves } = orderParts(stored);
    return moves.length ? [[lane, moves] as const] : [];
  });
  for (const [, moves] of all) {
    for (const move of moves) {
      count += move.paths.length + Number(!!move.before) + Number(!!move.after);
      if (count > MAX_ORDER_PATHS) return false;
    }
  }
  return new TextEncoder().encode(JSON.stringify(all)).length <= MAX_ORDER_BYTES;
}

export function mapOrderPaths(order: BoardOptions['cardOrder'], map: (path: string) => string | null): BoardOptions['cardOrder'] {
  if (!order) return order;
  let changed = false;
  const remap = (path: string) => {
    const next = typeof path === 'string' ? map(path) : null;
    if (next !== path) changed = true;
    return next;
  };
  const remapList = (paths: string[]) => {
    const mapped = [...new Set(paths.map(remap).filter((path): path is string => !!path))];
    if (mapped.length !== paths.length) changed = true;
    return mapped;
  };
  const next: NonNullable<BoardOptions['cardOrder']> = {};
  for (const [lane, stored] of Object.entries(order)) {
    const { prefix, moves } = orderParts(stored);
    const paths = remapList(prefix);
    const mapped = moves.flatMap((move) => {
      const items = remapList(move.paths);
      const before = move.before && remap(move.before);
      const after = move.after && remap(move.after);
      return items.length ? [{ paths: items, ...(before ? { before } : {}), ...(after ? { after } : {}) }] : [];
    });
    if (mapped.length) next[lane] = { ...(paths.length ? { prefix: paths } : {}), moves: mapped };
    else if (paths.length) next[lane] = paths;
    else changed = true;
  }
  return changed ? (Object.keys(next).length ? next : undefined) : order;
}

export function patchLaneOrders(
  current: BoardOptions['cardOrder'], snapshot: BoardOptions['cardOrder'], lanes: Iterable<string>,
  resolve: (path: string) => string | null,
): BoardOptions['cardOrder'] {
  const next = { ...current };
  for (const lane of lanes) {
    const order = snapshot?.[lane];
    const mapped = order && mapOrderPaths({ [lane]: order }, resolve)?.[lane];
    if (mapped) next[lane] = mapped;
    else delete next[lane];
  }
  return Object.keys(next).length ? next : undefined;
}

export function renameLane(options: BoardOptions, from: string, to: string, oldLabel: string, newLabel: string): BoardOptions {
  const replace = (keys?: string[]) => keys && [...new Set(keys.map((key) => key === from ? to : key))];
  const cardOrder = options.cardOrder && { ...options.cardOrder };
  if (cardOrder?.[from]) {
    const previous = orderParts(cardOrder[to]);
    const renamed = orderParts(cardOrder[from]);
    const prefix = [...new Set([...previous.prefix, ...renamed.prefix])];
    const moves = [...previous.moves, ...renamed.moves];
    cardOrder[to] = moves.length ? { ...(prefix.length ? { prefix } : {}), moves } : prefix;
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
