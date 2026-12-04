// Summarizes a V8 .heapsnapshot: self size by constructor, string totals, the largest strings, and the exact
// retained size of named objects (and of each of their properties) computed as "reachable from X but not from
// the GC roots once X is removed". Weak edges are ignored, as DevTools does.
// node scripts/perf/heap_snapshot_summary.mjs <file.heapsnapshot> [ClassName...]
import { readFileSync } from 'node:fs';

const [file, ...targets] = process.argv.slice(2);
const snap = JSON.parse(readFileSync(file, 'utf8'));
const meta = snap.snapshot.meta;
const NF = meta.node_fields.length;
const EF = meta.edge_fields.length;
const nTypes = meta.node_types[0];
const eTypes = meta.edge_types[0];
const iType = meta.node_fields.indexOf('type');
const iName = meta.node_fields.indexOf('name');
const iSelf = meta.node_fields.indexOf('self_size');
const iEdges = meta.node_fields.indexOf('edge_count');
const eType = meta.edge_fields.indexOf('type');
const eName = meta.edge_fields.indexOf('name_or_index');
const eTo = meta.edge_fields.indexOf('to_node');
const nodes = snap.nodes;
const edges = snap.edges;
const strings = snap.strings;
const N = nodes.length / NF;
const WEAK = eTypes.indexOf('weak');
const firstEdge = new Uint32Array(N + 1);
for (let i = 0, e = 0; i < N; i++) {
  firstEdge[i] = e;
  e += nodes[i * NF + iEdges] * EF;
  firstEdge[i + 1] = e;
}
const typeOf = (i) => nTypes[nodes[i * NF + iType]];
const nameOf = (i) => strings[nodes[i * NF + iName]];
const selfOf = (i) => nodes[i * NF + iSelf];

let total = 0;
const byClass = new Map();
let strCount = 0;
let strBytes = 0;
const bigStrings = [];
for (let i = 0; i < N; i++) {
  const s = selfOf(i);
  total += s;
  const t = typeOf(i);
  const key = t === 'object' || t === 'closure' ? `${t}:${nameOf(i)}` : t === 'string' || t === 'concatenated string' || t === 'sliced string' ? '(strings)' : `(${t})`;
  const c = byClass.get(key) ?? { count: 0, self: 0 };
  c.count++;
  c.self += s;
  byClass.set(key, c);
  if (key === '(strings)') {
    strCount++;
    strBytes += s;
    if (s > 4096) bigStrings.push([s, nameOf(i).slice(0, 50).replace(/\n/g, ' ')]);
  }
}

function reach(start, blocked) {
  const seen = new Uint8Array(N);
  if (blocked >= 0) seen[blocked] = 1;
  const stack = [start];
  seen[start] = 1;
  while (stack.length) {
    const n = stack.pop();
    for (let e = firstEdge[n]; e < firstEdge[n + 1]; e += EF) {
      if (edges[e + eType] === WEAK) continue;
      const to = edges[e + eTo] / NF;
      if (!seen[to]) {
        seen[to] = 1;
        stack.push(to);
      }
    }
  }
  return seen;
}

function retained(x) {
  const fromRoot = reach(0, x);
  const fromX = reach(x, -1);
  let size = 0;
  let count = 0;
  for (let i = 0; i < N; i++) if (fromX[i] && !fromRoot[i]) { size += selfOf(i); count++; }
  return { size, count };
}

const MB = (b) => +(b / 1048576).toFixed(2);
console.log(JSON.stringify({ file, nodes: N, totalMB: MB(total), stringsMB: MB(strBytes), strings: strCount }));
console.log('top classes by self size:');
for (const [k, v] of [...byClass].sort((a, b) => b[1].self - a[1].self).slice(0, 25)) console.log(`  ${MB(v.self).toString().padStart(8)} MB ${String(v.count).padStart(9)}  ${k}`);
console.log('largest strings:');
for (const [s, t] of bigStrings.sort((a, b) => b[0] - a[0]).slice(0, 10)) console.log(`  ${MB(s)} MB  ${JSON.stringify(t)}`);
// Targets: properties of the object the scenario stored as `window.__perfTargets` (class names are minified).
function propsOf(id) {
  const out = [];
  for (let e = firstEdge[id]; e < firstEdge[id + 1]; e += EF) {
    const t = eTypes[edges[e + eType]];
    if (t !== 'property') continue;
    const pname = strings[edges[e + eName]];
    if (pname === '__proto__' || pname === 'constructor') continue;
    out.push([pname, edges[e + eTo] / NF]);
  }
  return out;
}
let holder = -1;
for (let i = 0; i < N && holder < 0; i++) {
  for (let e = firstEdge[i]; e < firstEdge[i + 1]; e += EF) {
    if (eTypes[edges[e + eType]] === 'property' && strings[edges[e + eName]] === '__perfTargets') {
      holder = edges[e + eTo] / NF;
      break;
    }
  }
}
if (holder >= 0) {
  for (const [name, id] of propsOf(holder)) {
    if (targets.length && !targets.includes(name)) continue;
    const r = retained(id);
    console.log(`retained ${name}: ${MB(r.size)} MB in ${r.count} objects`);
    const rows = propsOf(id).map(([p, to]) => [p, retained(to).size, typeOf(to), nameOf(to)]).filter((x) => x[1] > 65536).sort((a, b) => b[1] - a[1]);
    for (const [p, sz, t, n] of rows.slice(0, 20)) console.log(`    .${p}: ${MB(sz)} MB (${t} ${n})`);
  }
}
