// Memory attribution: heap snapshots of the renderer and each worker at idle, then an ablation that releases one
// subsystem at a time and records footprint and heap after each step. Destructive; run on a throwaway profile.
// Env: PERF_SNAPSHOT_DIR (where .heapsnapshot files go), PERF_IDLE_MS.
const fs = require('node:fs');
const path = require('node:path');

async function snapshot(ctx, sessionId, file) {
  const out = fs.openSync(file, 'w');
  const onMsg = (method, params, sid) => {
    if (method === 'HeapProfiler.addHeapSnapshotChunk' && (sid || undefined) === sessionId) fs.writeSync(out, params.chunk);
  };
  ctx.cdp.on(onMsg);
  await ctx.cdp.send('HeapProfiler.enable', {}, sessionId);
  await ctx.cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: false }, sessionId);
  ctx.cdp.off(onMsg);
  fs.closeSync(out);
  return fs.statSync(file).size;
}

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, metrics, env, workers } = ctx;
  const dir = env.PERF_SNAPSHOT_DIR;
  await waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined)', 240000, 100);
  // Load the search index the way the first query would.
  await evaluate('window.__tessera.search.search("lorem").then((r) => r.length)');
  await sleep(Number(env.PERF_IDLE_MS || 15000));
  const steps = [];
  const record = async (name) => {
    const m = await metrics({ gc: true });
    const tab = m.appMetrics.find((a) => a.type === 'Tab');
    steps.push({ step: name, totalFootprintMB: m.totals.footprintMB, tabFootprintMB: tab && tab.footprintMB, heaps: m.heaps, dom: m.dom, appMetrics: m.appMetrics });
  };
  await record('idle');
  // Named handles for heap_snapshot_summary.mjs, since class names are minified in the build.
  await evaluate(`(() => { const a = window.__tessera; const ws = a.workspace; window.__perfTargets = { metadata: a.metadata, search: a.search, vault: a.vault, workspace: ws, commands: a.commands, settings: a.settings, files: a.files, ui: a.ui, editors: ws.leaves().map((l) => l.editor) }; return true; })()`);
  const snaps = {};
  if (dir) {
    fs.mkdirSync(dir, { recursive: true });
    await ctx.gcAll();
    snaps.renderer = await snapshot(ctx, undefined, path.join(dir, 'renderer.heapsnapshot'));
    for (const [sid, w] of workers) snaps[w.url] = await snapshot(ctx, sid, path.join(dir, `worker-${path.basename(w.url).split('-')[0]}.heapsnapshot`));
  }
  await evaluate('delete window.__perfTargets; true');
  const counts = await evaluate(`(() => {
    const m = window.__tessera.metadata;
    let links = 0, sections = 0, headings = 0, tags = 0, tasks = 0, json = 0, n = 0;
    for (const c of m.caches.values()) { n++; links += c.links.length + c.embeds.length; sections += c.sections.length; headings += c.headings.length; tags += c.tags.length; tasks += c.tasks.length; if (n <= 500) json += JSON.stringify(c).length; }
    return { files: n, links, sections, headings, tags, tasks, avgJsonChars: Math.round(json / Math.min(n, 500)), leaves: window.__tessera.workspace.leaves ? window.__tessera.workspace.leaves().length : null };
  })()`);
  // Ablation, cheapest first. Each step keeps the previous ones.
  await evaluate(`(async () => { const ws = window.__tessera.workspace; for (const l of [...ws.leaves()]) { try { ws.closeLeaf(l); } catch {} } })()`).catch(() => {});
  await sleep(1500);
  await record('tabs closed');
  await evaluate('window.__tessera.search.dispose(); true');
  await sleep(1500);
  await record('search worker terminated');
  await evaluate(`(() => { const m = window.__tessera.metadata; m.dispose(); for (const k of ['caches','targets','sourceKeys','keySources','resolvedLinks','unresolvedLinks','backIndex','unresolvedBack','fileTags','tagFiles','fileProps','propStats']) m[k].clear(); return true; })()`);
  await sleep(1500);
  await record('metadata cleared');
  return { counts, snaps, steps };
};
