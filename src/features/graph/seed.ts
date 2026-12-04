/**
 * Initial positions for nodes the layout has not placed yet. Nodes next to a placed node start
 * beside it, so an added note appears near its links instead of at the edge of the graph; the
 * rest go on a phyllotaxis spiral, d3's default, scaled so the first frame is already readable.
 */
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export function seedPositions(x: Float64Array, y: Float64Array, placed: Uint8Array, links: Uint32Array, random: () => number): void {
  const n = placed.length;
  let any = false;
  for (let i = 0; i < n; i++) if (placed[i]) any = true;
  if (any) {
    // Breadth-first from placed nodes: each new node starts beside the neighbor that reached it.
    const adj = adjacency(n, links);
    const queue = new Uint32Array(n);
    let head = 0;
    let tail = 0;
    for (let i = 0; i < n; i++) if (placed[i]) queue[tail++] = i;
    while (head < tail) {
      const v = queue[head++];
      for (let k = adj.start[v]; k < adj.start[v + 1]; k++) {
        const w = adj.list[k];
        if (placed[w]) continue;
        const a = random() * Math.PI * 2;
        const r = 20 + random() * 30;
        x[w] = x[v] + Math.cos(a) * r;
        y[w] = y[v] + Math.sin(a) * r;
        placed[w] = 1;
        queue[tail++] = w;
      }
    }
  }
  let s = 0;
  const put = (i: number) => {
    const r = 14 * Math.sqrt(0.5 + s);
    const a = s * GOLDEN;
    x[i] = r * Math.cos(a);
    y[i] = r * Math.sin(a);
    placed[i] = 1;
    s++;
  };
  for (let i = 0; i < n; i++) if (!placed[i]) put(i);
}

/** Undirected CSR adjacency. */
export function adjacency(n: number, links: Uint32Array): { start: Uint32Array; list: Uint32Array } {
  const start = new Uint32Array(n + 1);
  for (let k = 0; k < links.length; k++) start[links[k] + 1]++;
  for (let i = 0; i < n; i++) start[i + 1] += start[i];
  const fill = start.slice(0, n);
  const list = new Uint32Array(links.length);
  for (let k = 0; k < links.length; k += 2) {
    const a = links[k];
    const b = links[k + 1];
    list[fill[a]++] = b;
    list[fill[b]++] = a;
  }
  return { start, list };
}
