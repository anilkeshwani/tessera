/**
 * Force layout shared by the Web Worker and the main-thread fallback. The simulation's own timer
 * is stopped; `LayoutEngine` drives ticks in a budgeted loop so messages (drag, updates) are
 * handled between ticks.
 */
import { forceCenter, forceLink, forceManyBody, forceSimulation, forceX, forceY, type Simulation, type SimulationLinkDatum, type SimulationNodeDatum } from 'd3-force';

export interface ForceParams {
  center: number;
  repel: number;
  linkStrength: number;
  linkDistance: number;
}

export type LayoutInMessage =
  | { type: 'graph'; version: number; ids: string[]; links: Uint32Array; seeds?: Float32Array }
  | { type: 'forces'; params: ForceParams }
  | { type: 'drag'; index: number; x: number; y: number }
  | { type: 'release'; index: number }
  | { type: 'reheat'; alpha?: number }
  | { type: 'pause'; paused: boolean }
  | { type: 'dispose' };

export interface LayoutTick {
  type: 'tick';
  version: number;
  /** Interleaved x, y per node. Ownership is transferred. */
  positions: Float32Array;
  alpha: number;
  settled: boolean;
}

interface Node extends SimulationNodeDatum {
  id: string;
}

const FRAME_BUDGET_MS = 12;

export class LayoutEngine {
  private sim: Simulation<Node, SimulationLinkDatum<Node>>;
  private nodes: Node[] = [];
  private byId = new Map<string, Node>();
  private version = 0;
  private params: ForceParams = { center: 0.5, repel: 10, linkStrength: 0.6, linkDistance: 160 };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private paused = false;
  private dragging = 0;
  private lastPost = 0;

  constructor(private post: (msg: LayoutTick, transfer: Transferable[]) => void) {
    this.sim = forceSimulation<Node>([]).stop();
    this.applyForces([]);
  }

  handle(msg: LayoutInMessage): void {
    switch (msg.type) {
      case 'graph':
        this.setGraph(msg.version, msg.ids, msg.links, msg.seeds);
        break;
      case 'forces':
        this.params = msg.params;
        this.applyForces(null);
        this.reheat(0.35);
        break;
      case 'drag': {
        const n = this.nodes[msg.index];
        if (!n) break;
        if (n.fx == null) this.dragging++;
        n.fx = msg.x;
        n.fy = msg.y;
        this.sim.alphaTarget(0.25);
        this.reheat(Math.max(this.sim.alpha(), 0.25));
        break;
      }
      case 'release': {
        const n = this.nodes[msg.index];
        if (n && n.fx != null) {
          n.fx = null;
          n.fy = null;
          this.dragging = Math.max(0, this.dragging - 1);
        }
        if (!this.dragging) this.sim.alphaTarget(0);
        break;
      }
      case 'reheat':
        this.reheat(msg.alpha ?? 0.5);
        break;
      case 'pause':
        this.paused = msg.paused;
        if (!this.paused) this.schedule();
        break;
      case 'dispose':
        clearTimeout(this.timer);
        this.sim.stop();
        break;
    }
  }

  private setGraph(version: number, ids: string[], links: Uint32Array, seeds?: Float32Array): void {
    this.version = version;
    const prev = this.byId;
    const next = new Map<string, Node>();
    const nodes: Node[] = new Array(ids.length);
    let fresh = 0;
    for (let i = 0; i < ids.length; i++) {
      let n = prev.get(ids[i]);
      if (!n) {
        n = { id: ids[i] };
        if (seeds && !Number.isNaN(seeds[i * 2])) {
          n.x = seeds[i * 2];
          n.y = seeds[i * 2 + 1];
        }
        fresh++;
      }
      n.index = i;
      next.set(ids[i], n);
      nodes[i] = n;
    }
    // New nodes start next to an already placed neighbor so updates do not explode outward.
    if (prev.size && fresh) {
      for (let k = 0; k < links.length; k += 2) {
        const a = nodes[links[k]];
        const b = nodes[links[k + 1]];
        if (a.x === undefined && b.x !== undefined && prev.has(b.id)) jitterNear(a, b);
        else if (b.x === undefined && a.x !== undefined && prev.has(a.id)) jitterNear(b, a);
      }
    }
    this.nodes = nodes;
    this.byId = next;
    this.dragging = 0;
    const linkData: SimulationLinkDatum<Node>[] = new Array(links.length / 2);
    for (let k = 0; k < links.length; k += 2) linkData[k / 2] = { source: links[k], target: links[k + 1] };
    this.sim.nodes(nodes);
    this.applyForces(linkData);
    // Large graphs cool faster: the layout is legible long before d3's default 300 ticks.
    const n = nodes.length;
    this.sim.alphaDecay(n > 5000 ? 0.045 : n > 1500 ? 0.03 : 0.0228);
    this.sim.velocityDecay(n > 5000 ? 0.5 : 0.42);
    const fraction = prev.size ? fresh / Math.max(1, n) : 1;
    this.reheat(prev.size ? Math.min(1, 0.15 + fraction * 2) : 1);
    this.postNow(true);
  }

  private applyForces(links: SimulationLinkDatum<Node>[] | null): void {
    const p = this.params;
    const n = this.nodes.length;
    let link = this.sim.force('link') as ReturnType<typeof forceLink<Node, SimulationLinkDatum<Node>>> | undefined;
    if (!link) {
      link = forceLink<Node, SimulationLinkDatum<Node>>([]);
      this.sim.force('link', link);
    }
    if (links) link.links(links);
    link.distance(p.linkDistance * 0.5).strength(p.linkStrength * 0.9);
    this.sim.force(
      'charge',
      forceManyBody<Node>()
        .strength(-p.repel * 18)
        .theta(n > 3000 ? 1.1 : 0.9)
        .distanceMax(n > 3000 ? 600 : 800),
    );
    this.sim.force('center', forceCenter<Node>(0, 0).strength(1));
    this.sim.force('x', forceX<Node>(0).strength(p.center * 0.12));
    this.sim.force('y', forceY<Node>(0).strength(p.center * 0.12));
  }

  private reheat(alpha: number): void {
    if (alpha > this.sim.alpha()) this.sim.alpha(alpha);
    this.schedule();
  }

  private schedule(): void {
    if (this.timer !== undefined || this.paused) return;
    this.timer = setTimeout(() => this.loop(), 0);
  }

  private loop(): void {
    this.timer = undefined;
    if (this.paused) return;
    const settled = this.sim.alpha() < this.sim.alphaMin() && !this.dragging;
    if (settled) {
      this.postNow(true);
      return;
    }
    const start = now();
    do this.sim.tick();
    while (now() - start < FRAME_BUDGET_MS * 0.5 && this.nodes.length < 2000);
    const t = now();
    if (t - this.lastPost >= 14) this.postNow(false);
    this.timer = setTimeout(() => this.loop(), Math.max(0, 16 - (now() - start)));
  }

  private postNow(force: boolean): void {
    if (!force && this.nodes.length === 0) return;
    this.lastPost = now();
    const out = new Float32Array(this.nodes.length * 2);
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      out[i * 2] = n.x ?? 0;
      out[i * 2 + 1] = n.y ?? 0;
    }
    const alpha = this.sim.alpha();
    this.post({ type: 'tick', version: this.version, positions: out, alpha, settled: alpha < this.sim.alphaMin() && !this.dragging }, [out.buffer]);
  }
}

function jitterNear(n: Node, anchor: Node): void {
  const a = Math.random() * Math.PI * 2;
  const r = 20 + Math.random() * 30;
  n.x = anchor.x! + Math.cos(a) * r;
  n.y = anchor.y! + Math.sin(a) * r;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
