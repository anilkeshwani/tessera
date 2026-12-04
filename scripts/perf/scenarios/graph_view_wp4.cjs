// Global graph view with a fixed filter (existing notes only, no orphans), so builds with different graph
// defaults draw the same graph. Measures open to first frame with layout positions, the time after which the
// layout stops visibly moving, settle, frame gaps while panning, zooming past the label threshold and
// hovering a hub, memory at each stage, then closes the graph and reopens it to time the stored layout.
// Run with --foreground. Works on builds before and after the WP4 graph changes.
const SAMPLER = `(() => {
  // Movement of a fixed sample of nodes per frame, in px on a 1000 px view fitted to the layout.
  const r = (window.__gm = { frames: [], moves: [], on: true, prev: null });
  const loop = (t) => {
    if (!r.on) return;
    r.frames.push(t);
    const host = document.querySelector('.gr-view');
    const g = host && host.__graph;
    const p = g && g.positions;
    if (p && p.length > 2) {
      const n = p.length / 2;
      const step = Math.max(1, Math.floor(n / 600));
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      const cur = [];
      for (let i = 0; i < n; i += step) {
        const x = p[i * 2], y = p[i * 2 + 1];
        cur.push(x, y);
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      if (r.prev && r.prev.length === cur.length) {
        const s = 1000 / Math.max(1e-9, x1 - x0, y1 - y0);
        const d = [];
        for (let k = 0; k < cur.length; k += 2) d.push(Math.hypot(cur[k] - r.prev[k], cur[k + 1] - r.prev[k + 1]) * s);
        d.sort((a, b) => a - b);
        r.moves.push([t, d[Math.floor(d.length * 0.95)]]);
      }
      r.prev = cur;
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  return true;
})()`;

const gaps = (frames, a, b) => {
  const f = frames.filter((t) => t >= a && t <= b);
  if (f.length < 2) return { fps: 0 };
  const g = [];
  for (let i = 1; i < f.length; i++) g.push(f[i] - f[i - 1]);
  g.sort((x, y) => x - y);
  return { fps: +((f.length - 1) / ((f[f.length - 1] - f[0]) / 1000)).toFixed(1), p95GapMs: +g[Math.floor(g.length * 0.95)].toFixed(1), maxGapMs: +g[g.length - 1].toFixed(1), over16ms: g.filter((x) => x > 16.7).length, frames: g.length };
};

/** First time after which per-frame movement never exceeds `px` again. */
const stableAfter = (moves, px, from) => {
  let at = null;
  for (const [t, m] of moves) {
    if (t < from) continue;
    if (m > px) at = null;
    else if (at === null) at = t;
  }
  return at;
};

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, cdp, metrics } = ctx;
  await waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined)', 300000, 100);
  await evaluate(`(() => { const s = window.__tessera.settings; const d = s.data('graph', {}) || {}; s.setData('graph', { ...JSON.parse(JSON.stringify(d)), version: 2, global: { existingOnly: true, showOrphans: false, showTags: false, showAttachments: false } }); return true; })()`);
  await sleep(6000);
  const mem = (m) => ({ totals: m.totals, heaps: m.heaps, gpu: m.appMetrics.find((a) => a.type === 'GPU'), tab: m.appMetrics.find((a) => a.type === 'Tab') });
  const before = await metrics({ gc: true });
  await evaluate(SAMPLER);
  const G = 'document.querySelector(".gr-view").__graph';

  const openAndSettle = async () => {
    const tOpen = await evaluate('(() => { const t = performance.now(); window.__wp4Leaf = window.__tessera.workspace.openView("graph"); return t; })()');
    await waitFor(`!!(document.querySelector(".gr-view") && ${G} && ${G}.getStats().frames > 0 && document.querySelector(".gr-status") && ${G}.positions && ${G}.positions.length > 0)`, 60000, 5);
    const firstAny = await evaluate('performance.now()');
    let settledAt = null;
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const s = await evaluate(`(() => ({ ...${G}.getStats(), t: performance.now() }))()`);
      if (s.settled) { settledAt = s.settledAt || s.t; break; }
      await sleep(50);
    }
    const s = await evaluate(`${G}.getStats()`);
    const first = s.firstLayoutFrameAt && s.firstLayoutFrameAt >= tOpen ? s.firstLayoutFrameAt : firstAny;
    await sleep(400);
    const moves = await evaluate('window.__gm.moves');
    const stable = stableAfter(moves, 1, first);
    const calm = stableAfter(moves, 0.25, first);
    return {
      status: await evaluate('document.querySelector(".gr-status").textContent'),
      renderer: s.renderer, gpu: s.gpu, layoutInWorker: s.layoutInWorker, origin: s.layoutOrigin,
      firstFrameMs: Math.round(first - tOpen),
      stableMs: stable ? Math.round(stable - tOpen) : null,
      calmMs: calm ? Math.round(calm - tOpen) : null,
      settleMs: settledAt ? Math.round(settledAt - tOpen) : null,
      crossOriginIsolated: await evaluate('self.crossOriginIsolated === true'),
    };
  };

  const open1 = await openAndSettle();
  await sleep(800);
  const settledMem = await metrics({ gc: true });

  const rect = await evaluate('(() => { const r = document.querySelector(".gr-view").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()');
  const cx = Math.round(rect.x + rect.w * 0.5);
  const cy = Math.round(rect.y + rect.h * 0.5);
  const now = () => evaluate('performance.now()');
  const move = (x, y, buttons = 0) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: buttons ? 'left' : 'none', buttons });
  const wheel = (dy, x = cx, y = cy) => cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY: dy });
  const out = {};

  // Pan from an empty corner, zoomed to fit.
  await evaluate(`${G}.getStats(true), true`);
  let t0 = await now();
  const px = Math.round(rect.x + 30), py = Math.round(rect.y + rect.h - 30);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 0; i < 120; i++) { await move(px + Math.round(200 * Math.sin(i / 20)), py - Math.round(i * 1.5), 1); await sleep(16); }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px, y: py - 180, button: 'left', buttons: 0, clickCount: 1 });
  let t1 = await now();
  out.panFit = { ...(await evaluate(`${G}.getStats(true)`)), raf: null };
  out.panFitRaf = [t0, t1];

  // Zoom out and in around the center.
  await evaluate(`${G}.fit(false), true`);
  t0 = await now();
  for (let i = 0; i < 120; i++) { await wheel(i < 60 ? -12 : 12); await sleep(16); }
  t1 = await now();
  out.zoomFit = await evaluate(`${G}.getStats(true)`);
  out.zoomFitRaf = [t0, t1];

  // Deep zoom past the label threshold, then pan across labeled nodes and zoom in and out there.
  await evaluate(`${G}.fit(false), true`);
  for (let i = 0; i < 14; i++) { await wheel(-120); await sleep(60); }
  await sleep(500);
  await evaluate(`${G}.getStats(true), true`);
  t0 = await now();
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'middle', buttons: 4, clickCount: 1 });
  for (let i = 0; i < 120; i++) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx + Math.round(260 * Math.sin(i / 15)), y: cy + Math.round(160 * Math.cos(i / 19)), button: 'middle', buttons: 4 }); await sleep(16); }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'middle', buttons: 0, clickCount: 1 });
  for (let i = 0; i < 90; i++) { await wheel(i % 30 < 15 ? -20 : 20); await sleep(16); }
  t1 = await now();
  out.labelsZoomed = await evaluate(`${G}.getStats(true)`);
  out.labelsZoomedRaf = [t0, t1];

  // Hover sweep over the biggest hub and its surroundings at fit zoom.
  await evaluate(`${G}.fit(false), true`);
  await sleep(300);
  const hub = await evaluate(`(() => { const g = ${G}; const m = g.model; let best = 0; for (let i = 1; i < m.degree.length; i++) if (m.degree[i] > m.degree[best]) best = i; const p = g.screenPosition(m.ids[best]); const r = document.querySelector('.gr-view').getBoundingClientRect(); return { x: r.left + p.x, y: r.top + p.y, degree: m.degree[best] }; })()`);
  await evaluate(`${G}.getStats(true), true`);
  t0 = await now();
  for (let i = 0; i < 120; i++) { await move(Math.round(hub.x + 80 * Math.sin(i / 6)), Math.round(hub.y + 60 * Math.cos(i / 9))); await sleep(16); }
  t1 = await now();
  out.hover = { ...(await evaluate(`${G}.getStats(true)`)), hubDegree: hub.degree };
  out.hoverRaf = [t0, t1];

  const frames = await evaluate('window.__gm.frames');
  for (const k of ['panFit', 'zoomFit', 'labelsZoomed', 'hover']) {
    const [a, b] = out[`${k}Raf`];
    const s = out[k];
    out[k] = { ...gaps(frames, a, b), mainMeanMs: +s.meanFrameMs.toFixed(2), mainMaxMs: +s.maxFrameMs.toFixed(1), rendered: s.frames, labels: s.labels, hubDegree: s.hubDegree, linkFraction: s.linkFraction, maxRenderMs: s.maxRenderMs, maxLabelsMs: s.maxLabelsMs };
    delete out[`${k}Raf`];
  }

  // Close the graph, measure memory, reopen it (stored layout), close again.
  await evaluate('(() => { window.__tessera.workspace.closeLeaf(window.__wp4Leaf); return true; })()');
  await sleep(2500);
  const closedMem = await metrics({ gc: true });
  await evaluate('(() => { window.__gm.prev = null; return true; })()');
  const open2 = await openAndSettle();
  await evaluate('(() => { window.__tessera.workspace.closeLeaf(window.__wp4Leaf); window.__gm.on = false; return true; })()');
  await sleep(2500);
  const closedMem2 = await metrics({ gc: true });
  return { open: open1, interact: out, reopen: open2, mem: { before: mem(before), settled: mem(settledMem), closed: mem(closedMem), closedAfterReopen: mem(closedMem2) } };
};
