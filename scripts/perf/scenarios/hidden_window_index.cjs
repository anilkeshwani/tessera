// Time to metadata index ready with the window never shown (run with --env TESSERA_PERF_HIDDEN=1).
exports.run = async (ctx) => {
  await ctx.waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined)', 170000, 200);
  return await ctx.evaluate('({ indexReady: Math.round(window.__perfObs.indexReady), vis: document.visibilityState, stats: window.__tessera.metadata.stats })');
};
