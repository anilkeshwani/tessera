#!/usr/bin/env node
// Fails when the startup JavaScript of a Vite build grows past its budget.
//
//   node scripts/check_bundle_budget.mjs [distDir] [--json]
//
// "Startup" means the entry chunk named by index.html plus every chunk it imports statically
// (dynamic imports are not startup). The budgets keep the heavy features (Bases, canvas, graph,
// sync, workflow, panes, plugins) and their libraries out of that set.
import { readFileSync, existsSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const BUDGET = {
  /** Entry chunk, minified bytes. Measured 288,106 when the budget was set. */
  entryRaw: 320_000,
  /** Entry chunk, gzip bytes. */
  entryGzip: 105_000,
  /** Entry plus its static imports, minified bytes. */
  startupRaw: 340_000,
  /** Chunks that must stay out of the startup set. */
  forbidden: [/CanvasView/, /GraphView/, /isomorphic-git/, /mermaid/, /katex/i, /elk/i, /cytoscape/, /indexer\.worker/, /search\.worker/, /SettingsModal/],
};

// Matches `import{a as b}from"./x.js"`, `import"./x.js"` and `export*from"./x.js"` in minified code.
// A dynamic `import("./x.js")` has a parenthesis after the keyword, so it does not match.
const STATIC_IMPORT = /(?:^|[;}\s])(?:import|export)\b[^'"();]*?["'](\.[^"']+\.js)["']/g;

export function measureStartup(distDir) {
  const html = readFileSync(join(distDir, 'index.html'), 'utf8');
  const m = html.match(/<script[^>]*type="module"[^>]*src="([^"]+)"/);
  if (!m) throw new Error(`no module script in ${distDir}/index.html`);
  const entryPath = m[1].replace(/^\.?\//, '');
  const seen = new Map();
  const visit = (rel) => {
    if (seen.has(rel)) return;
    const file = join(distDir, rel);
    if (!existsSync(file)) throw new Error(`missing chunk ${rel}`);
    const code = readFileSync(file);
    seen.set(rel, { file: rel, raw: code.length, gzip: gzipSync(code).length });
    const text = code.toString('utf8');
    for (const imp of text.matchAll(STATIC_IMPORT)) visit(join(dirname(rel), imp[1]).replace(/\\/g, '/'));
  };
  visit(entryPath);
  const chunks = [...seen.values()];
  return {
    entry: chunks[0],
    chunks,
    startupRaw: chunks.reduce((n, c) => n + c.raw, 0),
    startupGzip: chunks.reduce((n, c) => n + c.gzip, 0),
  };
}

export function checkBudget(result, budget = BUDGET) {
  const errors = [];
  if (result.entry.raw > budget.entryRaw) errors.push(`entry chunk ${result.entry.file} is ${result.entry.raw} bytes, budget ${budget.entryRaw}`);
  if (result.entry.gzip > budget.entryGzip) errors.push(`entry chunk ${result.entry.file} is ${result.entry.gzip} bytes gzipped, budget ${budget.entryGzip}`);
  if (result.startupRaw > budget.startupRaw) errors.push(`startup chunks total ${result.startupRaw} bytes, budget ${budget.startupRaw}`);
  for (const c of result.chunks) for (const re of budget.forbidden) if (re.test(c.file)) errors.push(`${c.file} loads at startup but matches ${re}`);
  return errors;
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const dist = resolve(args.find((a) => !a.startsWith('--')) ?? 'dist');
  const result = measureStartup(dist);
  const errors = checkBudget(result);
  if (json) console.log(JSON.stringify({ ...result, errors }, null, 2));
  else {
    for (const c of result.chunks) console.log(`${String(c.raw).padStart(9)} raw ${String(c.gzip).padStart(8)} gzip  ${c.file}`);
    console.log(`startup total: ${result.startupRaw} raw, ${result.startupGzip} gzip across ${result.chunks.length} chunk(s)`);
  }
  if (errors.length) {
    for (const e of errors) console.error(`budget exceeded: ${e}`);
    process.exit(1);
  }
}
