export interface MosaicNode {
  id: number;
  x: number;
  y: number;
  group: number;
  links: number;
}

interface Group {
  id: number;
  count: number;
  big: number;
  x: number;
  y: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  start: number;
  cursor: number;
}

/** A group of `HUB_EVERY` notes earns one enlarged hub, up to `MAX_HUBS_PER_GROUP`. */
const HUB_EVERY = 6;
const MAX_HUBS_PER_GROUP = 2;
/** Empty cells kept around each patch: sides, above, and below for the caption. */
const PAD_X = 2;
const PAD_TOP = 1;
const PAD_BOTTOM = 3;

// Sparse chunks keep distant force-layout clusters from allocating an enormous grid.
class Occupancy {
  private chunks = new Map<string, Uint32Array>();

  rectangle(x: number, y: number, width: number, height: number, mark = false): boolean {
    const right = x + width;
    const bottom = y + height;
    for (let cy = Math.floor(y / 32); cy * 32 < bottom; cy++) {
      const fromY = Math.max(0, y - cy * 32);
      const toY = Math.min(32, bottom - cy * 32);
      for (let cx = Math.floor(x / 32); cx * 32 < right; cx++) {
        const key = `${cx},${cy}`;
        let chunk = this.chunks.get(key);
        if (!chunk) {
          if (!mark) continue;
          chunk = new Uint32Array(32);
          this.chunks.set(key, chunk);
        }
        const fromX = Math.max(0, x - cx * 32);
        const toX = Math.min(32, right - cx * 32);
        const mask = (2 ** (toX - fromX) - 1) << fromX;
        for (let row = fromY; row < toY; row++) {
          if (mark) chunk[row] |= mask;
          else if (chunk[row] & mask) return false;
        }
      }
    }
    return true;
  }
}

function spread(value: number): number {
  value = (value | (value << 8)) & 0x00ff00ff;
  value = (value | (value << 4)) & 0x0f0f0f0f;
  value = (value | (value << 2)) & 0x33333333;
  return (value | (value << 1)) & 0x55555555;
}

function morton(x: number, y: number): number {
  return (spread(x) | (spread(y) << 1)) >>> 0;
}

/** Output indices match input indices; positions are tile centers in input coordinate units. */
export function mosaicLattice(
  nodes: readonly MosaicNode[],
  opts?: { cell?: number; bigAt?: number },
): { x: Float32Array; y: Float32Array; size: Uint8Array } {
  const cell = opts?.cell ?? 18;
  const bigAt = opts?.bigAt ?? 6;
  if (!Number.isFinite(cell) || cell <= 0) throw new RangeError('Cell size must be finite and positive');
  const count = nodes.length;
  const x = new Float32Array(count);
  const y = new Float32Array(count);
  const size = new Uint8Array(count);
  if (!count) return { x, y, size };

  const byGroup = new Map<number, Group>();
  for (let i = 0; i < count; i++) {
    const node = nodes[i];
    let group = byGroup.get(node.group);
    if (!group) {
      group = {
        id: node.group, count: 0, big: 0, x: 0, y: 0,
        minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity,
        start: 0, cursor: 0,
      };
      byGroup.set(node.group, group);
    }
    size[i] = 1;
    group.count++;
    group.x += node.x;
    group.y += node.y;
    group.minX = Math.min(group.minX, node.x);
    group.minY = Math.min(group.minY, node.y);
    group.maxX = Math.max(group.maxX, node.x);
    group.maxY = Math.max(group.maxY, node.y);
  }

  // A group enlarges only its few best-linked notes, so tiles stay uniform and hubs stand out.
  const members = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const list = members.get(nodes[i].group);
    if (list) list.push(i);
    else members.set(nodes[i].group, [i]);
  }
  for (const [id, list] of members) {
    const group = byGroup.get(id)!;
    const hubs = Math.min(MAX_HUBS_PER_GROUP, Math.floor(group.count / HUB_EVERY));
    list.sort((a, b) => nodes[b].links - nodes[a].links || nodes[a].id - nodes[b].id || a - b);
    for (let k = 0; k < hubs && nodes[list[k]].links >= bigAt; k++) {
      size[list[k]] = 2;
      group.big++;
    }
  }

  const groups = [...byGroup.values()];
  groups.sort((a, b) => (b.count + 3 * b.big) - (a.count + 3 * a.big) || a.id - b.id);
  let offset = 0;
  for (const group of groups) {
    group.start = group.cursor = offset;
    offset += group.count;
  }
  const order = new Uint32Array(count);
  const inputKey = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const node = nodes[i];
    const group = byGroup.get(node.group)!;
    order[group.cursor++] = i;
    inputKey[i] = morton(
      Math.floor((node.x - group.minX) / (group.maxX - group.minX || 1) * 65535),
      Math.floor((node.y - group.minY) / (group.maxY - group.minY || 1) * 65535),
    );
  }

  const slotX = new Float32Array(count);
  const slotY = new Float32Array(count);
  const slotSize = new Uint8Array(count);
  const slotKey = new Uint32Array(count);
  const slotOrder = new Uint32Array(count);
  const occupied = new Occupancy();
  for (const group of groups) {
    const small = group.count - group.big;
    const fullBlocks = group.big + Math.floor(small / 4);
    const blocks = fullBlocks + (small % 4 ? 1 : 0);
    let bx = 0, by = 0, dx = 1, dy = 0;
    let leg = 1, remaining = 1, turns = 0;
    let previousX = 0, previousY = 0;
    let written = 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let block = 0; block < blocks; block++) {
      // Full blocks connect every spiral step; only the last block can be partial.
      const big = block < group.big;
      const tiles = big ? 1 : block < fullBlocks ? 4 : small % 4;
      for (let tile = 0; tile < tiles; tile++) {
        let tx = tile & 1;
        let ty = tile >> 1;
        if (block === fullBlocks && block > 0) {
          // A partial block starts on the edge touching its predecessor.
          if (previousX !== bx) {
            tx = tile >> 1;
            ty = tile & 1;
            if (previousX > bx) tx = 1 - tx;
          } else if (previousY > by) ty = 1 - ty;
        }
        const extent = big ? 2 : 1;
        const left = bx * 2 + (big ? 0 : tx);
        const top = by * 2 + (big ? 0 : ty);
        slotX[written] = left + extent / 2;
        slotY[written] = top + extent / 2;
        slotSize[written] = extent;
        slotOrder[written] = written;
        written++;
        minX = Math.min(minX, left);
        minY = Math.min(minY, top);
        maxX = Math.max(maxX, left + extent);
        maxY = Math.max(maxY, top + extent);
      }
      previousX = bx;
      previousY = by;
      bx += dx;
      by += dy;
      if (--remaining === 0) {
        const nextDx = -dy;
        dy = dx;
        dx = nextDx;
        if (++turns % 2 === 0) leg++;
        remaining = leg;
      }
    }

    const width = maxX - minX;
    const height = maxY - minY;
    for (let i = 0; i < written; i++) {
      slotKey[i] = morton(
        Math.floor((slotX[i] - minX) / width * 65535),
        Math.floor((slotY[i] - minY) / height * 65535),
      );
    }
    // Matching spatial orders preserves neighborhoods without a nearest-neighbor scan per tile.
    const members = order.subarray(group.start, group.start + group.count);
    members.sort((a, b) => size[a] - size[b] || inputKey[a] - inputKey[b] || nodes[a].id - nodes[b].id || a - b);
    const slots = slotOrder.subarray(0, written);
    slots.sort((a, b) => slotSize[a] - slotSize[b] || slotKey[a] - slotKey[b] || a - b);

    const homeX = Math.round(group.x / group.count / cell - width / 2);
    const homeY = Math.round(group.y / group.count / cell - height / 2);
    let left = homeX, top = homeY;
    bx = by = 0;
    dx = 1;
    dy = 0;
    leg = remaining = 1;
    turns = 0;
    // Patch-sized steps bound collision search work when many centroids coincide.
    const stride = Math.max(1, Math.floor(Math.min(width, height) / 2));
    const free = () => occupied.rectangle(left - PAD_X, top - PAD_TOP, width + PAD_X * 2, height + PAD_TOP + PAD_BOTTOM);
    while (!free()) {
      bx += dx;
      by += dy;
      left = homeX + bx * stride;
      top = homeY + by * stride;
      if (--remaining === 0) {
        const nextDx = -dy;
        dy = dx;
        dx = nextDx;
        if (++turns % 2 === 0) leg++;
        remaining = leg;
      }
    }
    occupied.rectangle(left - PAD_X, top - PAD_TOP, width + PAD_X * 2, height + PAD_TOP + PAD_BOTTOM, true);
    for (let i = 0; i < members.length; i++) {
      x[members[i]] = (left + slotX[slots[i]] - minX) * cell;
      y[members[i]] = (top + slotY[slots[i]] - minY) * cell;
    }
  }
  return { x, y, size };
}
