// Self and inclusive time per function in a .cpuprofile, mapped back to source files through the build's source maps.
// node scripts/perf/cpuprofile_summary.mjs <profile.cpuprofile> <perfAppDir/dist/assets> [top=30]
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { SourceMapConsumer } from 'source-map-js';

const [file, assets, topArg] = process.argv.slice(2);
const top = Number(topArg || 30);
const p = JSON.parse(readFileSync(file, 'utf8'));
const consumers = new Map();
const mapFor = (url) => {
  const name = basename(url.split('?')[0]);
  if (!consumers.has(name)) {
    const f = [join(assets, `${name}.map`), join(assets, 'lazy', `${name}.map`)].find(existsSync);
    consumers.set(name, f ? new SourceMapConsumer(JSON.parse(readFileSync(f, 'utf8'))) : null);
  }
  return consumers.get(name);
};
const label = (cf) => {
  if (!cf.url) return cf.functionName || `(${cf.functionName || 'program'})`;
  const c = mapFor(cf.url);
  if (c) {
    const o = c.originalPositionFor({ line: cf.lineNumber + 1, column: cf.columnNumber });
    if (o.source) return `${o.name || cf.functionName || '(anon)'} ${o.source.replace(/^.*node_modules\//, '').replace(/^(\.\.\/)+/, '')}:${o.line}`;
  }
  return `${cf.functionName || '(anon)'} ${basename(cf.url)}:${cf.lineNumber + 1}`;
};
const byId = new Map(p.nodes.map((n) => [n.id, n]));
const parent = new Map();
for (const n of p.nodes) for (const c of n.children || []) parent.set(c, n.id);
const self = new Map();
const incl = new Map();
let total = 0;
for (let i = 0; i < p.samples.length; i++) {
  const dt = (p.timeDeltas[i + 1] ?? p.timeDeltas[i] ?? 0) / 1000;
  const n = byId.get(p.samples[i]);
  const l = label(n.callFrame);
  if (l === '(idle)') continue;
  total += dt;
  self.set(l, (self.get(l) || 0) + dt);
  const seen = new Set();
  for (let id = n.id; id !== undefined; id = parent.get(id)) {
    const k = label(byId.get(id).callFrame);
    if (seen.has(k)) continue;
    seen.add(k);
    incl.set(k, (incl.get(k) || 0) + dt);
  }
}
console.log(`busy ${total.toFixed(0)} ms`);
console.log('self time:');
for (const [k, v] of [...self].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`  ${v.toFixed(1).padStart(8)} ms  ${k}`);
console.log('inclusive time:');
for (const [k, v] of [...incl].sort((a, b) => b[1] - a[1]).slice(0, top)) console.log(`  ${v.toFixed(1).padStart(8)} ms  ${k}`);
