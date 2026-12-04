// Global graph view: time to first frame, layout settle time, frame rate while the simulation runs and while
// panning and zooming with real input events, and memory before and after. Run with --foreground.
const FRAME_COUNTER = `(() => {
  const r = (window.__fps = { frames: [], on: true });
  const loop = (t) => { if (r.on) { r.frames.push(t); requestAnimationFrame(loop); } };
  requestAnimationFrame(loop);
  return true;
})()`;

const fpsBetween = (frames, a, b) => {
  const f = frames.filter((t) => t >= a && t <= b);
  if (f.length < 2) return { fps: 0, worstGapMs: null };
  let worst = 0;
  const gaps = [];
  for (let i = 1; i < f.length; i++) { worst = Math.max(worst, f[i] - f[i - 1]); gaps.push(f[i] - f[i - 1]); }
  gaps.sort((x, y) => x - y);
  return { fps: +((f.length - 1) / ((f[f.length - 1] - f[0]) / 1000)).toFixed(1), worstGapMs: +worst.toFixed(1), p95GapMs: +gaps[Math.floor(gaps.length * 0.95)].toFixed(1), over33ms: gaps.filter((g) => g > 33.4).length };
};

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, cdp, metrics } = ctx;
  await waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined)', 300000, 100);
  await sleep(8000);
  const before = await metrics({ gc: true });
  await evaluate(FRAME_COUNTER);
  const tOpen = await evaluate('(() => { const t = performance.now(); window.__tessera.workspace.openView("graph"); return t; })()');
  await waitFor('!!(document.querySelector(".gr-view") && document.querySelector(".gr-view").__graph && document.querySelector(".gr-view").__graph.getStats().frames > 0 && document.querySelector(".gr-status"))', 60000, 10);
  const first = await evaluate('performance.now()');
  const info = await evaluate(`(() => { const g = document.querySelector('.gr-view').__graph; const s = g.getStats(); return { renderer: s.renderer, layoutInWorker: s.layoutInWorker, status: document.querySelector('.gr-status').textContent, canvas: [document.querySelector('.gr-view canvas').width, document.querySelector('.gr-view canvas').height] }; })()`);
  // Settle: poll the layout state reported by the worker.
  let settledAt = null;
  const deadline = Date.now() + 90000;
  const simStats = [];
  while (Date.now() < deadline) {
    const s = await evaluate('(() => { const s = document.querySelector(".gr-view").__graph.getStats(true); return { ...s, t: performance.now() }; })()');
    simStats.push(s);
    if (s.settled) { settledAt = s.t; break; }
    await sleep(250);
  }
  info.layoutInWorkerAtSettle = await evaluate('document.querySelector(".gr-view").__graph.getStats().layoutInWorker');
  const frames1 = await evaluate('window.__fps.frames');
  const duringSim = fpsBetween(frames1, first, settledAt ?? frames1[frames1.length - 1]);
  const meanFrameMsSim = simStats.length ? +(simStats.reduce((a, s) => a + s.meanFrameMs * s.frames, 0) / Math.max(1, simStats.reduce((a, s) => a + s.frames, 0))).toFixed(2) : null;
  const maxFrameMsSim = simStats.reduce((m, s) => Math.max(m, s.maxFrameMs), 0);
  await sleep(1000);
  const settledMem = await metrics({ gc: true });

  // Pan: drag on the background for 2 s at 60 Hz, then wheel-zoom in and out for 2 s.
  const rect = await evaluate('(() => { const r = document.querySelector(".gr-view").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()');
  const cx = Math.round(rect.x + rect.w * 0.5);
  const cy = Math.round(rect.y + rect.h * 0.5);
  await evaluate('document.querySelector(".gr-view").__graph.getStats(true), true');
  const tPan = await evaluate('performance.now()');
  // Press on an empty corner so the drag pans instead of moving a node.
  const px = Math.round(rect.x + 30), py = Math.round(rect.y + rect.h - 30);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 0; i < 120; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px + Math.round(200 * Math.sin(i / 20)), y: py - Math.round(i * 1.5), button: 'left', buttons: 1 });
    await sleep(16);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py - 180, button: 'left', buttons: 0, clickCount: 1 });
  const tPanEnd = await evaluate('performance.now()');
  const panStats = await evaluate('document.querySelector(".gr-view").__graph.getStats(true)');
  for (let i = 0; i < 120; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY: i < 60 ? -12 : 12 });
    await sleep(16);
  }
  const tZoomEnd = await evaluate('performance.now()');
  const zoomStats = await evaluate('document.querySelector(".gr-view").__graph.getStats(true)');
  // Hover sweep: pointer moves without buttons, which runs hit testing on every move.
  for (let i = 0; i < 60; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx + i * 4 - 120, y: cy, buttons: 0 });
    await sleep(16);
  }
  const tHoverEnd = await evaluate('performance.now()');
  const frames2 = await evaluate('(window.__fps.on = false, window.__fps.frames)');
  const after = await metrics({ gc: true });
  return {
    info,
    timeToFirstFrameMs: Math.round(first - tOpen),
    settleMs: settledAt ? Math.round(settledAt - tOpen) : null,
    duringSim,
    meanFrameMsSim,
    maxFrameMsSim,
    pan: { ...fpsBetween(frames2, tPan, tPanEnd), meanFrameMs: +panStats.meanFrameMs.toFixed(2), maxFrameMs: +panStats.maxFrameMs.toFixed(1), rendered: panStats.frames },
    zoom: { ...fpsBetween(frames2, tPanEnd, tZoomEnd), meanFrameMs: +zoomStats.meanFrameMs.toFixed(2), maxFrameMs: +zoomStats.maxFrameMs.toFixed(1), rendered: zoomStats.frames, labels: zoomStats.labels },
    hover: fpsBetween(frames2, tZoomEnd, tHoverEnd),
    memBefore: { totals: before.totals, heaps: before.heaps, tab: before.appMetrics.find((a) => a.type === 'Tab'), gpu: before.appMetrics.find((a) => a.type === 'GPU') },
    memSettled: { totals: settledMem.totals, heaps: settledMem.heaps, tab: settledMem.appMetrics.find((a) => a.type === 'Tab'), gpu: settledMem.appMetrics.find((a) => a.type === 'GPU') },
    memAfter: { totals: after.totals, heaps: after.heaps, tab: after.appMetrics.find((a) => a.type === 'Tab'), gpu: after.appMetrics.find((a) => a.type === 'GPU') },
  };
};
