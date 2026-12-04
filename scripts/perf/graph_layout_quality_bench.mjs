// Times the graph force layout to a movement-based settle and scores the result, so a faster settle cannot come
// from cooling early. Runs in plain Node (no DOM, no GPU) with the engine's own pacing.
//
// node scripts/perf/graph_layout_quality_bench.mjs [--core <layoutCore.ts>] [--family vault|clustered] [--runs 3]
//   [--seeds phyllotaxis|none] [sizes...]
//
// Per run it reports:
//   firstPostMs     time to the first posted frame
//   stableMs        time after which no posted frame moves the 95th-percentile node more than 1 px, measured on a
//                   1000 px viewport fitted to the layout ("first stable-looking frame")
//   calmMs          same with 0.25 px ("settled to the eye")
//   settledMs       time the engine reports settled
//   stress          normalized stress against graph distances from 40 BFS sources (lower is better)
//   edgeCv          coefficient of variation of edge lengths (lower is more uniform)
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { generateVault } from '../synthetic_vault_lib.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const core = resolve(opt('core', join(root, 'src/features/graph/layoutCore.ts')));
const family = opt('family', 'vault');
const runs = Number(opt('runs', '3'));
const seedMode = opt('seeds', 'phyllotaxis');
const sizes = args.map(Number).filter(Boolean);

const dir = mkdtempSync(join(tmpdir(), 'tessera-graph-quality-'));
const outfile = join(dir, 'layoutCore.mjs');
await build({ entryPoints: [core], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'error', nodePaths: [join(root, 'node_modules')] });
const { LayoutEngine } = await import(pathToFileURL(outfile).href);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Resolved-link graph of the synthetic vault (scripts/generate_synthetic_vault.mjs), orphans dropped. */
function vaultGraph(n) {
  const notes = generateVault(n, 1);
  const byTitle = new Map();
  notes.forEach((note, i) => {
    const title = note.path.replace(/^.*\//, '').replace(/\.md$/, '');
    if (!byTitle.has(title)) byTitle.set(title, i);
  });
  const seen = new Set();
  const pairs = [];
  notes.forEach((note, i) => {
    for (const m of note.text.matchAll(/\[\[([^\]|#]+)/g)) {
      const j = byTitle.get(m[1]);
      if (j === undefined || j === i) continue;
      const key = i * 0x4000000 + j;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push(i, j);
    }
  });
  return compact(notes.length, pairs);
}

/** Communities around hubs with sparse bridges, about 2 links per node, like a real vault's resolved links. */
function clusteredGraph(n) {
  const rnd = mulberry32(11);
  const topics = Math.max(4, Math.round(Math.sqrt(n) / 2));
  const topicOf = new Uint32Array(n);
  const members = Array.from({ length: topics }, () => []);
  for (let i = 0; i < n; i++) {
    const t = i < topics ? i : Math.floor(Math.pow(rnd(), 1.3) * topics);
    topicOf[i] = t;
    members[t].push(i);
  }
  const pairs = [];
  for (let i = topics; i < n; i++) {
    const t = topicOf[i];
    if (rnd() < 0.7) pairs.push(i, t);
    const peers = members[t];
    const k = rnd() < 0.6 ? 1 : 2;
    for (let j = 0; j < k; j++) {
      const p = peers[Math.floor(Math.pow(rnd(), 1.8) * peers.length)];
      if (p !== i) pairs.push(i, p);
    }
    if (rnd() < 0.03) pairs.push(i, Math.floor(rnd() * n));
  }
  for (let t = 1; t < topics; t++) pairs.push(t, Math.floor(rnd() * t));
  return compact(n, pairs);
}

/** Drops unlinked nodes and renumbers, as the default graph filter does. */
function compact(n, pairs) {
  const deg = new Uint32Array(n);
  for (const v of pairs) deg[v]++;
  const remap = new Int32Array(n).fill(-1);
  let m = 0;
  for (let i = 0; i < n; i++) if (deg[i]) remap[i] = m++;
  const links = new Uint32Array(pairs.length);
  for (let k = 0; k < pairs.length; k++) links[k] = remap[pairs[k]];
  return { ids: Array.from({ length: m }, (_, i) => `n${i}`), links };
}

function phyllotaxis(n) {
  const GOLDEN = Math.PI * (3 - Math.sqrt(5));
  const p = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const r = 14 * Math.sqrt(0.5 + i);
    p[i * 2] = r * Math.cos(i * GOLDEN);
    p[i * 2 + 1] = r * Math.sin(i * GOLDEN);
  }
  return p;
}

/** 95th-percentile node movement between two frames in px on a 1000 px viewport fitted to `b`. */
function movementPx(a, b) {
  const n = b.length / 2;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = b[i * 2], y = b[i * 2 + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const scale = 1000 / Math.max(1e-9, x1 - x0, y1 - y0);
  const d = new Float32Array(n);
  for (let i = 0; i < n; i++) d[i] = Math.hypot(b[i * 2] - a[i * 2], b[i * 2 + 1] - a[i * 2 + 1]) * scale;
  d.sort();
  return d[Math.floor(n * 0.95)];
}

function quality(pos, g) {
  const n = g.ids.length;
  const adjStart = new Uint32Array(n + 1);
  const L = g.links;
  for (let k = 0; k < L.length; k++) adjStart[L[k] + 1]++;
  for (let i = 0; i < n; i++) adjStart[i + 1] += adjStart[i];
  const fill = adjStart.slice(0, n);
  const adj = new Uint32Array(L.length);
  for (let k = 0; k < L.length; k += 2) {
    adj[fill[L[k]]++] = L[k + 1];
    adj[fill[L[k + 1]]++] = L[k];
  }
  const rnd = mulberry32(5);
  const dist = new Int32Array(n);
  const queue = new Uint32Array(n);
  let sDD = 0, sD2 = 0;
  const samples = [];
  for (let s = 0; s < 40; s++) {
    const src = Math.floor(rnd() * n);
    dist.fill(-1);
    dist[src] = 0;
    let h = 0, t = 0;
    queue[t++] = src;
    while (h < t) {
      const v = queue[h++];
      for (let k = adjStart[v]; k < adjStart[v + 1]; k++) {
        const w = adj[k];
        if (dist[w] < 0) {
          dist[w] = dist[v] + 1;
          queue[t++] = w;
        }
      }
    }
    for (let i = 0; i < n; i++) {
      if (dist[i] <= 0) continue;
      const D = Math.hypot(pos[i * 2] - pos[src * 2], pos[i * 2 + 1] - pos[src * 2 + 1]);
      const d = dist[i];
      sDD += D / d;
      sD2 += (D * D) / (d * d);
      samples.push(D, d);
    }
  }
  const s = sDD / sD2;
  let stress = 0;
  for (let k = 0; k < samples.length; k += 2) {
    const r = (s * samples[k] - samples[k + 1]) / samples[k + 1];
    stress += r * r;
  }
  let sum = 0, sum2 = 0;
  for (let k = 0; k < L.length; k += 2) {
    const len = Math.hypot(pos[L[k] * 2] - pos[L[k + 1] * 2], pos[L[k] * 2 + 1] - pos[L[k + 1] * 2 + 1]);
    sum += len;
    sum2 += len * len;
  }
  const m = L.length / 2;
  const mean = sum / m;
  return { stress: +(stress / (samples.length / 2)).toFixed(4), edgeCv: +(Math.sqrt(Math.max(0, sum2 / m - mean * mean)) / mean).toFixed(3) };
}

function runOnce(g) {
  const n = g.ids.length;
  return new Promise((done) => {
    const start = performance.now();
    let prev = null;
    let firstPostMs = 0;
    let stableMs = null;
    let calmMs = null;
    let frames = 0;
    const engine = new LayoutEngine((msg) => {
      const t = performance.now() - start;
      if (!msg.positions || msg.positions.length !== n * 2) return;
      frames++;
      if (!firstPostMs) firstPostMs = t;
      const pos = Float32Array.from(msg.positions);
      if (prev) {
        const mv = movementPx(prev, pos);
        if (mv > 1) stableMs = null;
        else if (stableMs === null) stableMs = t;
        if (mv > 0.25) calmMs = null;
        else if (calmMs === null) calmMs = t;
      }
      prev = pos;
      if (msg.settled && frames > 1) {
        engine.handle({ type: 'dispose' });
        done({ firstPostMs: Math.round(firstPostMs), stableMs: Math.round(stableMs ?? t), calmMs: Math.round(calmMs ?? t), settledMs: Math.round(t), frames, ...quality(pos, g) });
      }
      // Hand the buffer back the way the controller does, when the engine supports recycling.
      if (msg.positions.buffer.byteLength) engine.handle({ type: 'recycle', buffer: msg.positions.buffer });
    });
    const msg = { type: 'graph', version: 1, ids: g.ids, links: g.links };
    if (seedMode === 'phyllotaxis') msg.seeds = phyllotaxis(n);
    engine.handle(msg);
  });
}

const median = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
for (const size of sizes.length ? sizes : [2000, 10000, 25000]) {
  const g = family === 'clustered' ? clusteredGraph(size) : vaultGraph(size);
  const results = [];
  for (let r = 0; r < runs; r++) results.push(await runOnce(g));
  const keys = Object.keys(results[0]);
  const med = Object.fromEntries(keys.map((k) => [k, median(results.map((x) => x[k]))]));
  console.log(JSON.stringify({ family, nodes: g.ids.length, links: g.links.length / 2, runs, median: med, all: results }));
}
rmSync(dir, { recursive: true, force: true });
