// First search after launch: issues a query the moment the first note is on screen (the UI is usable) and
// records when the first results and the complete list arrive, in page time. Run it twice on one profile
// (--userdata) to measure a warm start, where the search worker restores its persisted index.
// Env: PERF_QUERY (default "lorem"), PERF_SETTLE_MS (idle wait at the end so the search index is persisted; default 15000).
exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, env } = ctx;
  const query = env.PERF_QUERY || 'lorem';
  await waitFor('!!(window.__perfObs && window.__perfObs.note !== undefined && window.__tessera)', 180000, 5);
  const first = await evaluate(`new Promise((resolve) => {
    const t0 = performance.now();
    const r = { query: ${JSON.stringify(query)}, issuedAt: t0, noteAt: window.__perfObs.note, firstMs: null, firstCount: 0, chunks: 0 };
    window.__tessera.search.search(r.query, { onResults: (res) => {
      r.chunks++;
      if (r.firstMs === null && res.length) { r.firstMs = performance.now() - t0; r.firstCount = res.length; }
    } }).then((res) => {
      r.completeMs = performance.now() - t0;
      r.completeCount = res.length;
      if (r.firstMs === null && res.length) { r.firstMs = r.completeMs; r.firstCount = res.length; }
      resolve(r);
    });
  })`);
  await waitFor('!!(window.__perfObs.indexReady !== undefined)', 240000, 50);
  await waitFor('!!(window.__tessera.search.stats && window.__tessera.search.stats.loadMs > 0)', 240000, 50);
  const steady = await evaluate(`(async () => {
    const out = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      const res = await window.__tessera.search.search(${JSON.stringify(query)});
      out.push({ ms: performance.now() - t0, count: res.length });
    }
    return out;
  })()`);
  const stats = await evaluate('({ search: { ...window.__tessera.search.stats }, metadata: { ...window.__tessera.metadata.stats }, indexReady: window.__perfObs.indexReady, note: window.__perfObs.note })');
  await sleep(Number(env.PERF_SETTLE_MS || 15000));
  return { first, steady, stats };
};
