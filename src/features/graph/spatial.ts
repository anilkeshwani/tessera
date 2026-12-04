/**
 * Uniform grid over node positions for hit testing: a counting sort into cells, rebuilt only when
 * positions changed since the last query, then each query scans the few cells under the pointer.
 */
export class SpatialGrid {
  private cellStart = new Int32Array(1);
  private items = new Int32Array(0);
  private x0 = 0;
  private y0 = 0;
  private cell = 1;
  private cols = 1;
  private rows = 1;
  private maxR = 0;
  private built: Float32Array | null = null;
  private builtStamp = -1;

  /** Rebuilds when `stamp` differs from the last build. */
  build(pos: Float32Array, radii: Float32Array, n: number, hidden: (i: number) => boolean, stamp: number): void {
    if (this.built === pos && this.builtStamp === stamp) return;
    this.built = pos;
    this.builtStamp = stamp;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let maxR = 0;
    for (let i = 0; i < n; i++) {
      const x = pos[i * 2];
      const y = pos[i * 2 + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (radii[i] > maxR) maxR = radii[i];
    }
    if (!n || !Number.isFinite(x0)) {
      this.cols = this.rows = 1;
      this.cellStart = new Int32Array(2);
      this.items = new Int32Array(0);
      return;
    }
    // About two nodes per cell on average, never smaller than the largest node.
    const area = Math.max(1, (x1 - x0) * (y1 - y0));
    this.cell = Math.max(maxR * 2, Math.sqrt((area * 2) / n), 1e-3);
    this.cols = Math.min(4096, Math.floor((x1 - x0) / this.cell) + 1);
    this.rows = Math.min(4096, Math.floor((y1 - y0) / this.cell) + 1);
    this.x0 = x0;
    this.y0 = y0;
    this.maxR = maxR;
    const cells = this.cols * this.rows;
    if (this.cellStart.length !== cells + 1) this.cellStart = new Int32Array(cells + 1);
    else this.cellStart.fill(0);
    if (this.items.length !== n) this.items = new Int32Array(n);
    const start = this.cellStart;
    const cellOf = (i: number) => this.cellIndex(pos[i * 2], pos[i * 2 + 1]);
    for (let i = 0; i < n; i++) if (!hidden(i)) start[cellOf(i) + 1]++;
    for (let c = 0; c < cells; c++) start[c + 1] += start[c];
    const fill = start.slice(0, cells);
    for (let i = 0; i < n; i++) if (!hidden(i)) this.items[fill[cellOf(i)]++] = i;
  }

  private cellIndex(x: number, y: number): number {
    const c = Math.min(this.cols - 1, Math.max(0, Math.floor((x - this.x0) / this.cell)));
    const r = Math.min(this.rows - 1, Math.max(0, Math.floor((y - this.y0) / this.cell)));
    return r * this.cols + c;
  }

  /**
   * Nearest node whose hit radius contains (wx, wy). `hitRadius(i)` gives a node's radius in world
   * units including any slop; `reach` bounds it from above for all nodes.
   */
  pick(pos: Float32Array, wx: number, wy: number, reach: number, hitRadius: (i: number) => number): number {
    const c0 = Math.max(0, Math.floor((wx - reach - this.x0) / this.cell));
    const c1 = Math.min(this.cols - 1, Math.floor((wx + reach - this.x0) / this.cell));
    const r0 = Math.max(0, Math.floor((wy - reach - this.y0) / this.cell));
    const r1 = Math.min(this.rows - 1, Math.floor((wy + reach - this.y0) / this.cell));
    let best = -1;
    let bestD = Infinity;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const cell = r * this.cols + c;
        for (let k = this.cellStart[cell]; k < this.cellStart[cell + 1]; k++) {
          const i = this.items[k];
          const dx = pos[i * 2] - wx;
          const dy = pos[i * 2 + 1] - wy;
          const d2 = dx * dx + dy * dy;
          const hr = hitRadius(i);
          if (d2 <= hr * hr && d2 < bestD) {
            bestD = d2;
            best = i;
          }
        }
      }
    }
    return best;
  }

  get largestRadius(): number {
    return this.maxR;
  }
}
