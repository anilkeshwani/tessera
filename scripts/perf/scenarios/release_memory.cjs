// Cost and effect of the renderer's memory release (`tesseraNative.releaseMemory`, webFrame.clearCache):
// how long the call blocks the page's main thread, and the tree's footprint before and after it, once at
// idle after launch and once after an external change to many notes (a big sync). No forced GC.
// Env: PERF_BURST (notes changed on disk; default 2000), PERF_IDLE_MS (wait after the index loads; default 60000), PERF_AFTER_BURST_MS (footprint timeline after the burst; default 40000).
const fs = require('node:fs');
const path = require('node:path');

// The call's own duration, then the delay until the next task runs and any long task in the next 2 s: the
// collection it triggers may run after the call returns.
const TIME_RELEASE = `new Promise((resolve) => {
  const long = [];
  const obs = new PerformanceObserver((l) => long.push(...l.getEntries().map((e) => e.duration)));
  obs.observe({ type: 'longtask' });
  const t0 = performance.now();
  window.tesseraNative.releaseMemory();
  const callMs = performance.now() - t0;
  const ch = new MessageChannel();
  ch.port1.onmessage = () => {
    const nextTaskMs = performance.now() - t0;
    setTimeout(() => { obs.disconnect(); resolve({ callMs, nextTaskMs, longTasksMs: long }); }, 2000);
  };
  ch.port2.postMessage(0);
})`;

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, footprint, pidsOfTree, env } = ctx;
  const total = () => {
    const fp = footprint(pidsOfTree().map((r) => r.pid));
    return +Object.values(fp).reduce((s, v) => s + (v ?? 0), 0).toFixed(1);
  };
  const reading = async (label) => {
    const before = total();
    const t = await evaluate(TIME_RELEASE);
    await sleep(3000);
    return { label, footprintBeforeMB: before, callMs: +t.callMs.toFixed(1), nextTaskMs: +t.nextTaskMs.toFixed(1), longTasksMs: t.longTasksMs, footprintAfterMB: total() };
  };
  await waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined && window.__tessera)', 240000, 50);
  await waitFor('!!(window.__tessera.search.stats && window.__tessera.search.stats.loadMs > 0)', 240000, 50);
  // The app's own release runs once after indexing and the search index write; wait well past it.
  await sleep(Number(env.PERF_IDLE_MS || 60000));
  const out = [await reading('idle after launch')];

  const vault = env.TESSERA_TEST_VAULT;
  const notes = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.md') && notes.length < Number(env.PERF_BURST || 2000)) notes.push(p);
    }
  };
  walk(vault);
  const parsedBefore = await evaluate('window.__tessera.metadata.stats.workerParsed + window.__tessera.metadata.stats.mainThreadParsed');
  const t0 = Date.now();
  for (const p of notes) fs.appendFileSync(p, '\nSynced line with [[Hub target]] and #synced\n');
  await waitFor(`window.__tessera.metadata.stats.workerParsed + window.__tessera.metadata.stats.mainThreadParsed >= ${parsedBefore + notes.length}`, 120000, 100);
  const burstMs = Date.now() - t0;
  // Footprint every 2 s while the app's own release (after the burst and the search index write) is due.
  const timeline = [];
  for (let t = 0; t < Number(env.PERF_AFTER_BURST_MS || 40000); t += 2000) {
    timeline.push([t / 1000, total()]);
    await sleep(2000);
  }
  out.push({ ...(await reading(`after an external change to ${notes.length} notes`)), burstMs, timeline });
  return out;
};
