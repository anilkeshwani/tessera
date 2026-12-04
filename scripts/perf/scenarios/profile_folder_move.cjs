// CPU profile of the renderer main thread while a 5,000-note folder moves (vault made with make_perf_vault.mjs
// --bulk 5000). Writes the raw .cpuprofile to PERF_PROFILE_OUT and reports every long task and frame gap over
// 50 ms. Summarize with cpuprofile_summary.mjs. Run with --foreground.
const fs = require('node:fs');

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, cdp, env } = ctx;
  await waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined)', 300000, 100);
  await sleep(5000);
  await evaluate(`(() => {
    const r = (window.__mv = { frames: [], tasks: [], on: true });
    const loop = (t) => { if (r.on) { r.frames.push(t); requestAnimationFrame(loop); } };
    requestAnimationFrame(loop);
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) r.tasks.push([e.startTime, e.duration]); }).observe({ type: 'longtask', buffered: false }); } catch {}
    return true;
  })()`);
  await evaluate('window.__tessera.vault.createFolder("Moved").then(() => true, () => true)');
  await sleep(1000);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  const t0 = await evaluate('performance.now()');
  await evaluate('(window.__mvDone = null, window.__tessera.files.rename("Bulk", "Moved/Bulk").then(() => (window.__mvDone = performance.now()), () => (window.__mvDone = -1)), true)');
  await waitFor('window.__mvDone !== null', 120000, 50);
  await evaluate('window.__tessera.metadata.idle ? window.__tessera.metadata.idle() : true');
  await sleep(1500);
  const t1 = await evaluate('performance.now()');
  const { profile } = await cdp.send('Profiler.stop');
  if (env.PERF_PROFILE_OUT) fs.writeFileSync(env.PERF_PROFILE_OUT, JSON.stringify(profile));
  const mv = await evaluate('(window.__mv.on = false, window.__mv)');
  const gaps = [];
  for (let i = 1; i < mv.frames.length; i++) if (mv.frames[i] >= t0 && mv.frames[i] <= t1 && mv.frames[i] - mv.frames[i - 1] > 50) gaps.push([Math.round(mv.frames[i - 1] - t0), Math.round(mv.frames[i] - mv.frames[i - 1])]);
  return {
    moveMs: Math.round((await evaluate('window.__mvDone')) - t0),
    gapsOver50ms: gaps,
    longTasks: mv.tasks.filter(([s]) => s >= t0 && s <= t1).map(([s, d]) => [Math.round(s - t0), Math.round(d)]),
  };
};
