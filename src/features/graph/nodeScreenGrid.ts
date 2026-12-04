/**
 * Bucketed node circles in screen space, built once per frame so a label placer can ask how many
 * nodes touch a box without scanning every node.
 */
export class NodeScreenGrid {
  private cells = new Map<number, number[]>();
  private maxR = 0;

  constructor(private cell = 32) {}

  /** Adds a node as a circle; its center decides the bucket. */
  add(x: number, y: number, r: number): void {
    const key = this.key(Math.floor(x / this.cell), Math.floor(y / this.cell));
    const bucket = this.cells.get(key);
    if (bucket) bucket.push(x, y, r);
    else this.cells.set(key, [x, y, r]);
    if (r > this.maxR) this.maxR = r;
  }

  private key(c: number, r: number): number {
    return (c + 32768) * 65536 + (r + 32768);
  }

  /** Number of nodes whose circle's bounding box touches the box. */
  count(x0: number, y0: number, x1: number, y1: number): number {
    const c0 = Math.floor((x0 - this.maxR) / this.cell);
    const c1 = Math.floor((x1 + this.maxR) / this.cell);
    const r0 = Math.floor((y0 - this.maxR) / this.cell);
    const r1 = Math.floor((y1 + this.maxR) / this.cell);
    let n = 0;
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        const bucket = this.cells.get(this.key(c, r));
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k += 3) {
          const x = bucket[k];
          const y = bucket[k + 1];
          const rad = bucket[k + 2];
          if (x + rad >= x0 && x - rad <= x1 && y + rad >= y0 && y - rad <= y1) n++;
        }
      }
    }
    return n;
  }
}
