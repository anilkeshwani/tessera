// Median and range of the startup_memory.cjs results matching a glob-like prefix.
// node scripts/perf/summarize_startup_runs.mjs <file.json>...
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
const runs = files.map((f) => ({ f, d: JSON.parse(readFileSync(f, 'utf8')) })).filter((r) => r.d.ok);
const get = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
const tab = (m) => m.appMetrics.find((a) => a.type === 'Tab');
const byType = (m, t) => m.appMetrics.filter((a) => a.type === t).reduce((s, a) => s + (a.footprintMB ?? 0), 0);
const metrics = {
  'main shim loaded (process start to JS)': (r) => r.timeline.mainShimLoaded,
  'app ready': (r) => r.timeline['app-ready'],
  'window created': (r) => r.timeline['window-created'],
  'app navigation start': (r) => r.timeline['navigation-released'],
  'first paint': (r) => r.timeline.firstPaint,
  'first contentful paint': (r) => r.timeline.firstContentfulPaint,
  'main.tsx start': (r) => r.timeline.mainStartMark,
  'vault listed': (r) => r.timeline.vaultListed,
  'shell + explorer populated': (r) => r.timeline.explorerPopulated,
  'first note rendered': (r) => r.timeline.firstNoteRendered,
  'layout restored': (r) => r.timeline.restored,
  'largest contentful paint': (r) => r.timeline.lcp,
  'metadata index ready': (r) => r.timeline.indexReady,
  'first search "lorem" (ms)': (r) => r.search[0][1],
  'first tag search (ms)': (r) => r.search[2][1],
  'steady "lorem" (ms)': (r) => r.search[10][1],
  'steady rare word (ms)': (r) => r.search[11][1],
  'steady phrase (ms)': (r) => r.search[7][1],
  'footprint total, idle after GC (MB)': (r) => r.memIdleGc.totals.footprintMB,
  'footprint renderer (MB)': (r) => tab(r.memIdleGc).footprintMB,
  'footprint main (MB)': (r) => byType(r.memIdleGc, 'Browser'),
  'footprint GPU (MB)': (r) => byType(r.memIdleGc, 'GPU'),
  'footprint utility (MB)': (r) => byType(r.memIdleGc, 'Utility'),
  'renderer JS heap used (MB)': (r) => r.memIdleGc.heaps.renderer.usedMB,
  'search worker heap (MB)': (r) => Object.entries(r.memIdleGc.heaps).find(([k]) => k.includes('search'))?.[1].usedMB,
  'indexer worker heap (MB)': (r) => Object.entries(r.memIdleGc.heaps).find(([k]) => k.includes('indexer'))?.[1].usedMB,
  'main process JS heap (MB)': (r) => r.memIdleGc.mainProcess.heapUsedMB,
  'workingSet sum, no GC, right after index (MB)': (r) => r.memAfterIndexNoGc.totals.workingSetMB,
  'renderer workingSet, no GC (MB)': (r) => tab(r.memAfterIndexNoGc).workingSetMB,
  'footprint total, no GC, right after index (MB)': (r) => r.memAfterIndexNoGc.totals.footprintMB,
};
const fmt = (xs) => {
  const s = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!s.length) return 'n/a';
  const med = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return `${+med.toFixed(1)} (${+s[0].toFixed(1)} to ${+s[s.length - 1].toFixed(1)}, n=${s.length})`;
};
console.log(`runs: ${runs.length}/${files.length}; disturbed: ${runs.filter((r) => r.d.runner?.gate?.disturbed).length}; load at start: ${runs.map((r) => r.d.runner?.gate?.load1).join(', ')}`);
for (const [k, fn] of Object.entries(metrics)) console.log(`${k.padEnd(48)} ${fmt(runs.map((r) => { try { return fn(r.d.result); } catch { return null; } }))}`);
