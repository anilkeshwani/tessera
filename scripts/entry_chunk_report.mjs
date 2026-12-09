#!/usr/bin/env node
// Lists what the entry chunk of a build is made of, by source file, using the build's source map.
//
//   npx vite build --sourcemap --outDir dist-report      (web; Electron builds carry source maps already)
//   node scripts/entry_chunk_report.mjs dist-report [--group] [--top N]
//
// "raw" is the minified bytes each source contributes. "gzip" gzips that source's bytes alone, so
// it overstates what the source costs inside the whole chunk; use it to rank, and measure a change
// with scripts/check_bundle_budget.mjs. source-map-js ships with Vite (through PostCSS).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { measureStartup } from './check_bundle_budget.mjs';

const args = process.argv.slice(2);
const dist = resolve(args.find((a) => !a.startsWith('--')) ?? 'dist');
const group = args.includes('--group');
const top = Number(args[args.indexOf('--top') + 1]) || 60;

const { SourceMapConsumer } = createRequire(import.meta.url)('source-map-js');
const entry = measureStartup(dist).entry.file;
const code = readFileSync(join(dist, entry), 'utf8');
let map;
try {
  map = JSON.parse(readFileSync(join(dist, `${entry}.map`), 'utf8'));
} catch {
  console.error(`no source map next to ${entry}; build with --sourcemap`);
  process.exit(1);
}

const lineStart = [0];
for (let i = 0; i < code.length; i++) if (code[i] === '\n') lineStart.push(i + 1);
const marks = [];
new SourceMapConsumer(map).eachMapping((m) => marks.push([lineStart[m.generatedLine - 1] + m.generatedColumn, m.source ?? '(generated)']));
marks.sort((a, b) => a[0] - b[0]);

const parts = new Map();
for (let i = 0; i < marks.length; i++) {
  const [from, source] = marks[i];
  const to = i + 1 < marks.length ? marks[i + 1][0] : code.length;
  const key = source.replace(/^.*?\/(node_modules|src|docs)\//, '$1/');
  const name = group ? (key.startsWith('node_modules/') ? key.split('/').slice(0, key.startsWith('node_modules/@') ? 3 : 2) : key.split('/').slice(0, 3)).join('/') : key;
  (parts.get(name) ?? parts.set(name, []).get(name)).push(code.slice(from, to));
}

const rows = [...parts].map(([name, slices]) => {
  const text = slices.join('');
  return { name, raw: text.length, gzip: gzipSync(text).length };
}).sort((a, b) => b.raw - a.raw);

console.log(`${entry}: ${code.length} raw, ${gzipSync(code).length} gzip`);
console.log('      raw    gzip  source');
for (const r of rows.slice(0, top)) console.log(`${String(r.raw).padStart(9)} ${String(r.gzip).padStart(7)}  ${r.name}`);
