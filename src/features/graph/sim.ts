/**
 * Force simulation on flat typed arrays: velocity Verlet with link springs, Barnes-Hut repulsion,
 * centering and a weak pull toward the origin. It follows d3-force's formulas, so layouts look the
 * same, but keeps no per-node objects; the quadtree lives in preallocated typed arrays and is
 * rebuilt every tick without allocating.
 */

export interface SimParams {
  /** Repulsion per node, negative (d3 "charge strength"). */
  charge: number;
  theta: number;
  /** Repulsion is ignored beyond this distance, world units. */
  distanceMax: number;
  linkDistance: number;
  linkStrength: number;
  /** Pull toward the origin per tick, scaled by alpha (d3 forceX/forceY). */
  gravity: number;
  velocityDecay: number;
}

/** Deterministic PRNG so the same graph and seed give the same layout. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MAX_DEPTH = 48;
/** Points per shared tree walk in the repulsion pass. */
const GROUP = 24;
const THETA_GROUP = 1.25;

export class ForceSim {
  n = 0;
  x = new Float64Array(0);
  y = new Float64Array(0);
  vx = new Float64Array(0);
  vy = new Float64Array(0);
  /** Pinned position per node, NaN when free. */
  fx = new Float64Array(0);
  fy = new Float64Array(0);
  private src = new Uint32Array(0);
  private dst = new Uint32Array(0);
  private bias = new Float32Array(0);
  random: () => number = mulberry32(1);

  // Quadtree: cell c has 4 child slots. Slot value 0 is empty, k > 0 is cell k, k < 0 is a chain of
  // points starting at point -k - 1 (points share a leaf when they coincide or the tree is deep).
  private child = new Int32Array(0);
  private cellX = new Float64Array(0);
  private cellY = new Float64Array(0);
  private cellMass = new Float64Array(0);
  private cellSize = new Float64Array(0);
  private cellX0 = new Float64Array(0);
  private cellY0 = new Float64Array(0);
  /** Points below a cell are order[cellBegin[c] .. cellBegin[c] + cellCount[c]); the first cellDirect[c] sit in its own slots. */
  private cellBegin = new Int32Array(0);
  private cellCount = new Int32Array(0);
  private cellDirect = new Int32Array(0);
  /** Groups of nearby points that share one tree walk: [begin, end) ranges into `order`. */
  private groups = new Int32Array(0);
  private next = new Int32Array(0);
  /** Points in quadtree order, so consecutive nodes walk similar cells and stay in cache. */
  private order = new Int32Array(0);
  private cells = 0;
  private stack = new Int32Array(MAX_DEPTH * 4 + 8);

  setNodes(n: number): void {
    this.n = n;
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.vx = new Float64Array(n);
    this.vy = new Float64Array(n);
    this.fx = new Float64Array(n).fill(NaN);
    this.fy = new Float64Array(n).fill(NaN);
    this.next = new Int32Array(n);
    this.order = new Int32Array(n);
    this.groups = new Int32Array(n * 2 + 2);
    // A quadtree over n points has fewer than 2n internal cells unless points nearly coincide;
    // `grow` handles the rest.
    this.allocCells(Math.max(16, n * 2));
  }

  private allocCells(cap: number): void {
    this.child = new Int32Array(cap * 4);
    this.cellX = new Float64Array(cap);
    this.cellY = new Float64Array(cap);
    this.cellMass = new Float64Array(cap);
    this.cellSize = new Float64Array(cap);
    this.cellX0 = new Float64Array(cap);
    this.cellY0 = new Float64Array(cap);
    this.cellBegin = new Int32Array(cap);
    this.cellCount = new Int32Array(cap);
    this.cellDirect = new Int32Array(cap);
  }

  /** Links as [source, target] pairs. Bias follows d3: the lighter end moves more. */
  setLinks(links: Uint32Array): void {
    const m = links.length >> 1;
    this.src = new Uint32Array(m);
    this.dst = new Uint32Array(m);
    this.bias = new Float32Array(m);
    const count = new Uint32Array(this.n);
    for (let k = 0; k < m; k++) {
      const a = links[k * 2];
      const b = links[k * 2 + 1];
      this.src[k] = a;
      this.dst[k] = b;
      count[a]++;
      count[b]++;
    }
    for (let k = 0; k < m; k++) {
      const ca = count[this.src[k]];
      this.bias[k] = ca / (ca + count[this.dst[k]]);
    }
  }

  get linkCount(): number {
    return this.src.length;
  }

  private jiggle(): number {
    return (this.random() - 0.5) * 1e-6;
  }

  /** One simulation step. Returns the mean squared displacement of free nodes. */
  tick(alpha: number, p: SimParams): number {
    const n = this.n;
    if (!n) return 0;
    this.linkForce(alpha, p);
    if (p.charge !== 0 && n > 1) this.manyBody(alpha, p);
    const { x, y, vx, vy, fx, fy } = this;
    // Centering: shift every node so the mean sits at the origin (d3 forceCenter, strength 1).
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      sx += x[i];
      sy += y[i];
    }
    sx /= n;
    sy /= n;
    const g = p.gravity * alpha;
    const decay = 1 - p.velocityDecay;
    let moved = 0;
    for (let i = 0; i < n; i++) {
      x[i] -= sx;
      y[i] -= sy;
      if (fx[i] === fx[i]) {
        x[i] = fx[i];
        y[i] = fy[i];
        vx[i] = 0;
        vy[i] = 0;
        continue;
      }
      const ax = (vx[i] - x[i] * g) * decay;
      const ay = (vy[i] - y[i] * g) * decay;
      vx[i] = ax;
      vy[i] = ay;
      x[i] += ax;
      y[i] += ay;
      moved += ax * ax + ay * ay;
    }
    return moved / n;
  }

  private linkForce(alpha: number, p: SimParams): void {
    const { x, y, vx, vy, src, dst, bias } = this;
    const dist = p.linkDistance;
    const k = alpha * p.linkStrength;
    for (let e = 0; e < src.length; e++) {
      const s = src[e];
      const t = dst[e];
      let dx = x[t] + vx[t] - x[s] - vx[s];
      let dy = y[t] + vy[t] - y[s] - vy[s];
      if (dx === 0) dx = this.jiggle();
      if (dy === 0) dy = this.jiggle();
      const l = Math.sqrt(dx * dx + dy * dy);
      const f = ((l - dist) / l) * k;
      dx *= f;
      dy *= f;
      const b = bias[e];
      vx[t] -= dx * b;
      vy[t] -= dy * b;
      vx[s] += dx * (1 - b);
      vy[s] += dy * (1 - b);
    }
  }

  private buildTree(): void {
    const { n, x, y } = this;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < n; i++) {
      if (x[i] < x0) x0 = x[i];
      if (x[i] > x1) x1 = x[i];
      if (y[i] < y0) y0 = y[i];
      if (y[i] > y1) y1 = y[i];
    }
    // A randomly shifted root moves the cell boundaries every tick. With fixed boundaries the
    // approximation error has the same seams each tick and nodes settle into straight lines along them.
    const extent = Math.max(x1 - x0, y1 - y0, 1e-6) * 1.0001;
    const size = extent * 1.25;
    x0 -= this.random() * (size - (x1 - x0));
    y0 -= this.random() * (size - (y1 - y0));
    this.cells = 1;
    this.child.fill(0, 0, 4);
    this.cellX0[0] = x0;
    this.cellY0[0] = y0;
    this.cellSize[0] = size;
    for (let i = 0; i < n; i++) this.insert(i);
    const { child, next, order, stack } = this;
    let k = 0;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const c = stack[--sp];
      this.cellBegin[c] = k;
      for (let q = 3; q >= 0; q--) {
        const v = child[c * 4 + q];
        if (v > 0) stack[sp++] = v;
        else if (v < 0) for (let j = -v - 1; j >= 0; j = next[j]) order[k++] = j;
      }
      this.cellDirect[c] = k - this.cellBegin[c];
    }
  }

  private newCell(x0: number, y0: number, size: number): number {
    if (this.cells >= this.cellSize.length) this.grow();
    const c = this.cells++;
    this.child.fill(0, c * 4, c * 4 + 4);
    this.cellX0[c] = x0;
    this.cellY0[c] = y0;
    this.cellSize[c] = size;
    return c;
  }

  private grow(): void {
    const old = { child: this.child, cellX0: this.cellX0, cellY0: this.cellY0, cellSize: this.cellSize };
    this.allocCells(this.cellSize.length * 2);
    this.child.set(old.child);
    this.cellX0.set(old.cellX0);
    this.cellY0.set(old.cellY0);
    this.cellSize.set(old.cellSize);
  }

  /**
   * Splits the points into groups of at most GROUP nearby points: whole small subtrees, plus the
   * points sitting directly in larger cells.
   */
  private makeGroups(): number {
    const { stack, child, cellCount, cellBegin, cellDirect, groups } = this;
    let g = 0;
    let sp = 0;
    stack[sp++] = 0;
    while (sp > 0) {
      const c = stack[--sp];
      if (cellCount[c] <= GROUP) {
        groups[g++] = cellBegin[c];
        groups[g++] = cellBegin[c] + cellCount[c];
        continue;
      }
      if (cellDirect[c]) {
        groups[g++] = cellBegin[c];
        groups[g++] = cellBegin[c] + cellDirect[c];
      }
      for (let q = 0; q < 4; q++) {
        const v = child[c * 4 + q];
        if (v > 0) stack[sp++] = v;
      }
    }
    return g >> 1;
  }

  private insert(i: number): void {
    const px = this.x[i];
    const py = this.y[i];
    this.next[i] = -1;
    let c = 0;
    for (let depth = 0; ; depth++) {
      const half = this.cellSize[c] / 2;
      const mx = this.cellX0[c] + half;
      const my = this.cellY0[c] + half;
      const q = (px >= mx ? 1 : 0) | (py >= my ? 2 : 0);
      const slot = c * 4 + q;
      const v = this.child[slot];
      if (v === 0) {
        this.child[slot] = -i - 1;
        return;
      }
      if (v > 0) {
        c = v;
        continue;
      }
      // Occupied by a point chain: chain on when coincident or too deep, else split the slot.
      const j = -v - 1;
      if ((this.x[j] === px && this.y[j] === py) || depth >= MAX_DEPTH) {
        this.next[i] = j;
        this.child[slot] = -i - 1;
        return;
      }
      const nc = this.newCell(q & 1 ? mx : this.cellX0[c], q & 2 ? my : this.cellY0[c], half);
      this.child[slot] = nc;
      // Re-seat the existing chain in the new cell; the loop then places point i.
      const h = half / 2;
      const jq = (this.x[j] >= this.cellX0[nc] + h ? 1 : 0) | (this.y[j] >= this.cellY0[nc] + h ? 2 : 0);
      this.child[nc * 4 + jq] = v;
      c = nc;
    }
  }

  /** Mass and center of mass per cell, bottom-up: children always have larger indices than parents. */
  private accumulate(strength: number): void {
    const { child, cellX, cellY, cellMass, x, y, next } = this;
    for (let c = this.cells - 1; c >= 0; c--) {
      let m = 0;
      let sx = 0;
      let sy = 0;
      let count = 0;
      for (let q = 0; q < 4; q++) {
        const v = child[c * 4 + q];
        if (v > 0) {
          count += this.cellCount[v];
          const w = cellMass[v];
          m += w;
          sx += cellX[v] * w;
          sy += cellY[v] * w;
        } else if (v < 0) {
          for (let j = -v - 1; j >= 0; j = next[j]) {
            count++;
            m += strength;
            sx += x[j] * strength;
            sy += y[j] * strength;
          }
        }
      }
      this.cellCount[c] = count;
      cellMass[c] = m;
      cellX[c] = m ? sx / m : 0;
      cellY[c] = m ? sy / m : 0;
    }
  }

  /**
   * Barnes-Hut repulsion, one tree walk per group of nearby points. A cell is approximated by its
   * center of mass when it is far from the group's whole bounding box, which is at least as strict
   * as d3's per-point test, so accuracy matches d3 while the walk cost is shared by the group.
   */
  private manyBody(alpha: number, p: SimParams): void {
    this.buildTree();
    const strength = p.charge;
    this.accumulate(strength);
    const groupCount = this.makeGroups();
    const { x, y, vx, vy, child, cellX, cellY, cellMass, cellSize, next, stack, order, groups } = this;
    // The box distance understates each point's distance, so the per-group test runs at a slightly
    // larger theta than d3's per-point one for about the same accuracy.
    const theta = p.theta * THETA_GROUP;
    const theta2 = theta * theta;
    // Repulsion fades out smoothly between half and one and a half times distanceMax. A hard
    // cutoff (d3's) leaves visible rings where nodes pile up at the cutoff distance.
    const near = p.distanceMax * 0.5;
    const near2 = near * near;
    const dMax = Number.isFinite(p.distanceMax) ? p.distanceMax * 1.5 : Infinity;
    const dMax2 = dMax * dMax;
    const span = dMax - near;
    const fade = (l: number): number => {
      if (l <= near2) return 1;
      const t = (Math.sqrt(l) - near) / span;
      return 1 - t * t * (3 - 2 * t);
    };
    const dMin2 = 1;
    const pointForce = strength * alpha;
    for (let gi = 0; gi < groupCount; gi++) {
      const a = groups[gi * 2];
      const b = groups[gi * 2 + 1];
      let gx0 = Infinity;
      let gy0 = Infinity;
      let gx1 = -Infinity;
      let gy1 = -Infinity;
      for (let k = a; k < b; k++) {
        const i = order[k];
        if (x[i] < gx0) gx0 = x[i];
        if (x[i] > gx1) gx1 = x[i];
        if (y[i] < gy0) gy0 = y[i];
        if (y[i] > gy1) gy1 = y[i];
      }
      let sp = 0;
      stack[sp++] = 0;
      while (sp > 0) {
        const c = stack[--sp];
        const mass = cellMass[c];
        if (!mass) continue;
        const cx = cellX[c];
        const cy = cellY[c];
        const ox = cx < gx0 ? gx0 - cx : cx > gx1 ? cx - gx1 : 0;
        const oy = cy < gy0 ? gy0 - cy : cy > gy1 ? cy - gy1 : 0;
        const box2 = ox * ox + oy * oy;
        const w = cellSize[c];
        if ((w * w) / theta2 < box2) {
          if (box2 >= dMax2) continue;
          const f0 = mass * alpha;
          for (let k = a; k < b; k++) {
            const i = order[k];
            let dx = cx - x[i];
            let dy = cy - y[i];
            let l = dx * dx + dy * dy;
            if (l >= dMax2) continue;
            if (dx === 0) (dx = this.jiggle()), (l += dx * dx);
            if (dy === 0) (dy = this.jiggle()), (l += dy * dy);
            if (l < dMin2) l = Math.sqrt(dMin2 * l);
            const f = (f0 / l) * fade(l);
            vx[i] += dx * f;
            vy[i] += dy * f;
          }
          continue;
        }
        // Every point of the cell lies within its diagonal of the centroid.
        const reach = dMax + w * 1.4143;
        if (box2 >= reach * reach) continue;
        for (let q = 0; q < 4; q++) {
          const v = child[c * 4 + q];
          if (v > 0) {
            stack[sp++] = v;
            continue;
          }
          if (v === 0) continue;
          for (let j = -v - 1; j >= 0; j = next[j]) {
            const xj = x[j];
            const yj = y[j];
            for (let k = a; k < b; k++) {
              const i = order[k];
              if (i === j) continue;
              let ex = xj - x[i];
              let ey = yj - y[i];
              let d2 = ex * ex + ey * ey;
              if (d2 >= dMax2) continue;
              if (ex === 0) (ex = this.jiggle()), (d2 += ex * ex);
              if (ey === 0) (ey = this.jiggle()), (d2 += ey * ey);
              if (d2 < dMin2) d2 = Math.sqrt(dMin2 * d2);
              const f = (pointForce / d2) * fade(d2);
              vx[i] += ex * f;
              vy[i] += ey * f;
            }
          }
        }
      }
    }
  }
}
