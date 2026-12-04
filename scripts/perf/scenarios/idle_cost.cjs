// Idle cost with a vault open: CPU seconds per process, idle wakeups and energy impact from `top`, and the
// timers, animation frames and tasks the renderer runs while nothing changes (from a 30 s trace).
// Env: PERF_TRACE_FILE (where the trace goes), PERF_IDLE_WINDOW_S (default 30), PERF_OPEN_GRAPH=1 leaves a graph tab open.
const { execFile } = require('node:child_process');
const fs = require('node:fs');

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, app, env } = ctx;
  const windowS = Number(env.PERF_IDLE_WINDOW_S || 30);
  await waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined)', 300000, 200);
  await evaluate('window.__tessera.search.search("lorem").then(() => true)');
  if (env.PERF_OPEN_GRAPH === '1') {
    await evaluate('(window.__tessera.workspace.openView("graph"), true)');
  }
  await sleep(20000);
  const vis = await evaluate('({ vis: document.visibilityState, focus: document.hasFocus() })');
  const pids = app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, name: m.name }));
  const cpu0 = Object.fromEntries(app.getAppMetrics().map((m) => [m.pid, m.cpu.cumulativeCPUUsage]));
  const top = new Promise((resolve) => {
    const args = ['-l', String(windowS + 1), '-s', '1', '-stats', 'pid,cpu,idlew,power'];
    for (const p of pids) args.push('-pid', String(p.pid));
    execFile('top', args, { maxBuffer: 16 << 20 }, (_e, stdout) => resolve(stdout || ''));
  });
  const trace = env.PERF_TRACE_FILE;
  // Over CDP as JSON; Electron's contentTracing writes Perfetto protobuf.
  if (trace) await ctx.cdp.send('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline', 'toplevel', 'v8', 'blink.user_timing'] }, transferMode: 'ReturnAsStream', streamFormat: 'json' });
  const t0 = Date.now();
  await sleep(windowS * 1000);
  const elapsed = (Date.now() - t0) / 1000;
  if (trace) {
    const done = new Promise((resolve) => ctx.cdp.on((m, p) => m === 'Tracing.tracingComplete' && resolve(p.stream)));
    await ctx.cdp.send('Tracing.end');
    const stream = await done;
    const fd = fs.openSync(trace, 'w');
    for (;;) {
      const c = await ctx.cdp.send('IO.read', { handle: stream, size: 1 << 20 });
      fs.writeSync(fd, c.base64Encoded ? Buffer.from(c.data, 'base64') : c.data);
      if (c.eof) break;
    }
    fs.closeSync(fd);
    await ctx.cdp.send('IO.close', { handle: stream });
  }
  const cpu1 = Object.fromEntries(app.getAppMetrics().map((m) => [m.pid, m.cpu.cumulativeCPUUsage]));
  const topOut = await top;
  // Average the per-sample rows of each pid, skipping the first sample (top's first CPU reading is since launch).
  const rows = {};
  let sample = -1;
  for (const line of topOut.split('\n')) {
    if (line.startsWith('Processes:')) sample++;
    const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+(\d+)\s+([\d.]+)$/);
    if (m && sample >= 1) (rows[m[1]] ||= []).push({ cpu: +m[2], idlew: +m[3], power: +m[4] });
  }
  const perProcess = pids.map((p) => {
    const r = rows[p.pid] || [];
    const avg = (k) => (r.length ? +(r.reduce((s, x) => s + x[k], 0) / r.length).toFixed(2) : null);
    return { ...p, cpuSeconds: cpu1[p.pid] != null && cpu0[p.pid] != null ? +(cpu1[p.pid] - cpu0[p.pid]).toFixed(3) : null, topCpuPct: avg('cpu'), idleWakeupsPerS: avg('idlew'), energyImpact: avg('power'), samples: r.length };
  });
  let events = null;
  if (trace && fs.existsSync(trace)) {
    const t = JSON.parse(fs.readFileSync(trace, 'utf8'));
    const list = Array.isArray(t) ? t : t.traceEvents;
    const count = {};
    for (const e of list) {
      if (!['TimerFire', 'FireAnimationFrame', 'FunctionCall', 'EvaluateScript', 'Layout', 'UpdateLayoutTree', 'Paint', 'ResizeObserver', 'IntersectionObserverController::computeIntersections', 'RunTask', 'ThreadControllerImpl::RunTask', 'v8.callFunction', 'MajorGC', 'MinorGC', 'V8.GC_SCAVENGER', 'BlinkGC.AtomicPhase', 'ParseHTML'].includes(e.name)) continue;
      if (e.ph === 'E') continue;
      const k = `${e.pid}:${e.name}`;
      count[k] = (count[k] || 0) + 1;
    }
    const timers = {};
    for (const e of list) if (e.name === 'TimerFire' && e.args && e.args.data) { const d = e.args.data; const k = `${d.timerId}`; timers[k] = (timers[k] || 0) + 1; }
    events = { counts: count, timerFiresByTimerId: Object.entries(timers).sort((a, b) => b[1] - a[1]).slice(0, 10) };
  }
  return { windowS: elapsed, vis, perProcess, totalCpuSeconds: +perProcess.reduce((s, p) => s + (p.cpuSeconds || 0), 0).toFixed(3), events };
};
