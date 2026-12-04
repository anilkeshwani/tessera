// Times the graph force layout (src/features/graph/layoutCore.ts) in plain Node, no DOM, no GPU.
// node scripts/perf/graph_layout_bench.mjs [nodes...]   e.g. 2000 10000 25000
// Reports: cost of one simulation tick, ticks to settle, settle time when ticks run back to back (compute
// bound) and settle time with the engine's own pacing (what the worker does today).
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'tessera-graph-bench-'));
const outfile = join(dir, 'layoutCore.mjs');
await build({ entryPoints: [join(root, 'src/features/graph/layoutCore.ts')], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'error' });
const { LayoutEngine } = await import(pathToFileURL(outfile).href);

/** Random graph shaped like the synthetic vault: about 4.5 links per note, a few hubs, some unresolved targets. */
function makeGraph(n, seed = 7) {
  let a = seed >>> 0;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const ids = Array.from({ length: n }, (_, i) => `note-${i}.md`);
  const links = [];
  for (let i = 0; i < n; i++) {
    const k = 2 + Math.floor(rnd() * 6);
    for (let j = 0; j < k; j++) {
      const t = rnd() < 0.1 ? Math.floor(rnd() * Math.min(n, 50)) : Math.floor(rnd() * n);
      if (t !== i) links.push(i, t);
    }
  }
  return { ids, links: Uint32Array.from(links) };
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

const median = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];

async function benchPaced(n) {
  const g = makeGraph(n);
  let ticks = 0;
  let firstAt = 0;
  const start = performance.now();
  const done = new Promise((resolve) => {
    const engine = new LayoutEngine((msg) => {
      ticks++;
      if (!firstAt) firstAt = performance.now() - start;
      if (msg.settled && ticks > 1) {
        engine.handle({ type: 'dispose' });
        resolve(performance.now() - start);
      }
    });
    engine.handle({ type: 'graph', version: 1, ids: g.ids, links: g.links, seeds: phyllotaxis(n) });
  });
  let timer;
  const settleMs = await Promise.race([done, new Promise((r) => (timer = setTimeout(() => r(NaN), 120_000)))]);
  // A pending timer would keep Node alive for two minutes after the last result.
  clearTimeout(timer);
  return { settleMsPaced: Math.round(settleMs), postedFrames: ticks };
}

async function benchCompute(n) {
  const g = makeGraph(n);
  const engine = new LayoutEngine(() => {});
  engine.handle({ type: 'pause', paused: true });
  engine.handle({ type: 'graph', version: 1, ids: g.ids, links: g.links, seeds: phyllotaxis(n) });
  await new Promise((r) => setTimeout(r, 0));
  engine.handle({ type: 'pause', paused: true });
  const times = [];
  const t0 = performance.now();
  let ticks = 0;
  // `settled` is private in TypeScript but readable here: alpha below the floor or the layout calm for 8 ticks.
  while (!engine.settled && ticks < 2000) {
    const t = performance.now();
    engine.step(1);
    times.push(performance.now() - t);
    ticks++;
  }
  const total = performance.now() - t0;
  engine.handle({ type: 'dispose' });
  return { links: g.links.length / 2, ticksToSettle: ticks, tickMsMedian: +median(times).toFixed(2), tickMsMax: +Math.max(...times).toFixed(1), settleMsCompute: Math.round(total) };
}

const sizes = process.argv.slice(2).map(Number).filter(Boolean);
for (const n of sizes.length ? sizes : [2000, 10000, 25000]) {
  const c = await benchCompute(n);
  const p = await benchPaced(n);
  console.log(JSON.stringify({ nodes: n, ...c, ...p }));
}
rmSync(dir, { recursive: true, force: true });
