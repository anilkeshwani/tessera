// Startup timeline, first and steady search queries, and memory per process at idle.
// Run with run_perf_scenario.mjs; set PERF_IDLE_MS to change the idle wait before the memory snapshot.
const PAGE_TIMINGS = `(() => {
  const nav = performance.getEntriesByType('navigation')[0];
  return {
    timeOrigin: performance.timeOrigin,
    obs: window.__perfObs,
    marks: Object.fromEntries(performance.getEntriesByType('mark').map((m) => [m.name, Math.round(m.startTime)])),
    paint: Object.fromEntries(performance.getEntriesByType('paint').map((p) => [p.name, Math.round(p.startTime)])),
    nav: nav && { responseEnd: Math.round(nav.responseEnd), domInteractive: Math.round(nav.domInteractive), dcl: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd) },
    resources: performance.getEntriesByType('resource').map((r) => ({ name: r.name.split('/').pop(), start: Math.round(r.startTime), end: Math.round(r.responseEnd) })),
    stats: window.__tessera.metadata.stats,
    files: window.__tessera.vault.files().length,
    visibility: document.visibilityState,
  };
})()`;

const IDB_COUNT = `new Promise((res) => {
  const r = indexedDB.open('tessera-metadata:' + window.__tessera.vault.name);
  r.onsuccess = () => {
    const db = r.result;
    try {
      const c = db.transaction('files').objectStore('files').count();
      c.onsuccess = () => { res(c.result); db.close(); };
      c.onerror = () => res(-2);
    } catch { res(-3); }
  };
  r.onerror = () => res(-1);
})`;

const SEARCH = `(async () => {
  const s = window.__tessera.search;
  const out = [];
  for (const q of ['lorem', 'zyzzyvaquux', 'tag:#project', '"dolor sit"', 'lorem', 'zyzzyvaquux', 'tag:#project', '"dolor sit"', 'lorem', 'zyzzyvaquux', 'lorem', 'zyzzyvaquux']) {
    const t = performance.now();
    const r = await s.search(q);
    out.push([q, +(performance.now() - t).toFixed(1), r.length]);
  }
  return out;
})()`;

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, metrics, perf, app, env } = ctx;
  await waitFor('!!(window.__perfObs && window.__perfObs.note !== undefined && window.__perfObs.explorer !== undefined && window.__tessera)', 180000, 25);
  await waitFor('window.__perfObs.indexReady !== undefined', 180000, 25);
  ctx.ev('s:index-ready');
  const tIndexMain = Date.now();
  const memNoGc = await metrics({ gc: false });
  ctx.ev('s:mem1');
  const tSearch = Date.now();
  const search = await evaluate(SEARCH);
  // The cold run must leave a complete persisted cache behind, or the warm run measures a partial restore.
  ctx.ev('s:search');
  const files = await evaluate('window.__tessera.vault.files().filter((f) => /\\.md$/.test(f.path)).length');
  let idb = 0;
  const idbStart = Date.now();
  while (Date.now() - idbStart < 30000) {
    idb = await evaluate(IDB_COUNT);
    if (idb >= files) break;
    await sleep(500);
  }
  ctx.ev('s:idb');
  const page = await evaluate(PAGE_TIMINGS);
  await sleep(Number(env.PERF_IDLE_MS || 15000));
  const memIdle = await metrics({ gc: true });
  ctx.ev('s:mem2');
  const gpu = { feature: app.getGPUFeatureStatus(), info: await app.getGPUInfo('basic').catch(() => null) };
  const webgl = await evaluate(`(() => { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); if (!gl) return null; const i = gl.getExtension('WEBGL_debug_renderer_info'); const r = i ? gl.getParameter(i.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); gl.getExtension('WEBGL_lose_context')?.loseContext(); return r; })()`);
  const rel = (epoch) => (epoch == null ? null : epoch - perf.t0);
  const pageRel = (ms) => (ms == null ? null : Math.round(page.timeOrigin + ms - perf.t0));
  const events = Object.fromEntries(perf.events.map((e) => [e.name, rel(e.t)]));
  const o = page.obs;
  return {
    timeline: {
      mainShimLoaded: rel(perf.shim),
      ...events,
      pageTimeOrigin: Math.round(page.timeOrigin - perf.t0),
      firstPaint: pageRel(page.paint['first-paint']),
      firstContentfulPaint: pageRel(page.paint['first-contentful-paint']),
      domContentLoaded: pageRel(page.nav?.dcl),
      mainStartMark: pageRel(page.marks['tessera:main-start']),
      settings: pageRel(page.marks['tessera:settings']),
      vaultListed: pageRel(page.marks['tessera:vault-listed']),
      features: pageRel(page.marks['tessera:features']),
      shellDom: pageRel(o.shell),
      explorerPopulated: pageRel(o.explorer),
      editorChunk: pageRel(page.marks['tessera:editor-chunk']),
      restored: pageRel(page.marks['tessera:restored']),
      firstNoteRendered: pageRel(o.note),
      appCreated: pageRel(page.marks['tessera:app-created']),
      indexReady: pageRel(o.indexReady),
      indexReadyMark: pageRel(page.marks['tessera:index-ready']),
      firstSearchStart: rel(tSearch),
      lcp: pageRel(o.lcp),
      observerInstalled: pageRel(o.installedAt),
    },
    longtasks: o.longtasks,
    resources: page.resources,
    indexStats: page.stats,
    files: page.files,
    mdFiles: files,
    idbPersisted: idb,
    visibility: page.visibility,
    search,
    memAfterIndexNoGc: memNoGc,
    memIdleGc: memIdle,
    tIndexMain: rel(tIndexMain),
    gpu,
    webgl,
  };
};
