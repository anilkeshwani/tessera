// Summarizes a Chromium trace from a startup run (run_perf_scenario.mjs --trace): script compile and evaluate
// time per chunk, code cache use, and what the renderer main thread did before first contentful paint.
// node scripts/perf/startup_trace_summary.mjs <trace.json>
import { readFileSync } from 'node:fs';

const raw = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const ev = Array.isArray(raw) ? raw : raw.traceEvents;
const procName = {};
const threadName = {};
for (const e of ev) {
  if (e.ph === 'M' && e.name === 'process_name') procName[e.pid] = e.args.name;
  if (e.ph === 'M' && e.name === 'thread_name') threadName[`${e.pid}:${e.tid}`] = e.args.name;
}
const renderer = Object.keys(procName).find((p) => /Renderer/i.test(procName[p]) && ev.some((e) => e.pid == p && e.name === 'v8.compileModule'));
const main = Object.keys(threadName).find((k) => k.startsWith(`${renderer}:`) && threadName[k] === 'CrRendererMain');
const isMain = (e) => `${e.pid}:${e.tid}` === main;
const dur = (e) => (e.dur || 0) / 1000;
const short = (u) => String(u || '').split('/').pop().slice(0, 40);

// Paint events are not in this trace config; the app's own 'tessera:restored' mark (first note shown) ends the window.
const fcp = ev.find((e) => e.pid == renderer && e.name === 'tessera:restored');
const navStart = ev.find((e) => e.pid == renderer && e.name === 'navigationStart' && /app:\/\/tessera/.test(e.args?.data?.documentLoaderURL ?? ''));
const t0 = navStart ? navStart.ts : Math.min(...ev.filter((e) => e.pid == renderer && e.ts).map((e) => e.ts));
const rel = (ts) => Math.round((ts - t0) / 1000);

const perUrl = {};
const add = (url, k, ms) => {
  const u = short(url);
  perUrl[u] ||= { compile: 0, evaluate: 0, cacheConsume: 0, cacheProduce: 0, background: 0, firstAt: null };
  perUrl[u][k] += ms;
};
for (const e of ev) {
  if (e.pid != renderer || e.ph !== 'X') continue;
  const url = e.args?.data?.url ?? e.args?.fileName ?? e.args?.url;
  if (e.name === 'v8.compileModule' || e.name === 'v8.compile') { add(url, isMain(e) ? 'compile' : 'background', dur(e)); const u = short(url); if (perUrl[u].firstAt === null) perUrl[u].firstAt = rel(e.ts); }
  else if (e.name === 'v8.evaluateModule' || e.name === 'EvaluateScript') add(url, 'evaluate', dur(e));
  else if (e.name === 'v8.consumeCache' || e.name === 'v8.deserializeCodeCache') add(url, 'cacheConsume', dur(e));
  else if (e.name === 'v8.produceModuleCache' || e.name === 'v8.produceCache') add(url, 'cacheProduce', dur(e));
  else if (e.name === 'v8.parseOnBackground' || e.name === 'v8.parseOnBackgroundParsing') add(url, 'background', dur(e));
}
console.log(`renderer pid ${renderer}; navigation start = 0; layout restored (first note) at ${fcp ? rel(fcp.ts) : '?'} ms`);
console.log('script work per chunk (ms): compile on main / evaluate / background compile / cache consume / cache produce / first seen');
for (const [u, v] of Object.entries(perUrl).sort((a, b) => b[1].compile + b[1].evaluate - (a[1].compile + a[1].evaluate)).slice(0, 25)) {
  console.log(`  ${u.padEnd(42)} ${v.compile.toFixed(1).padStart(7)} ${v.evaluate.toFixed(1).padStart(8)} ${v.background.toFixed(1).padStart(7)} ${v.cacheConsume.toFixed(1).padStart(6)} ${v.cacheProduce.toFixed(1).padStart(6)}  @${v.firstAt}`);
}
// Main-thread top-level tasks before first note, by the dominant child event name.
const end = fcp ? fcp.ts : t0 + 3e6;
const tasks = ev.filter((e) => isMain(e) && e.ph === 'X' && (e.name === 'ThreadControllerImpl::RunTask' || e.name === 'RunTask') && e.ts >= t0 && e.ts <= end);
let busy = 0;
for (const t of tasks) busy += dur(t);
const kinds = {};
for (const e of ev) {
  if (!isMain(e) || e.ph !== 'X' || e.ts < t0 || e.ts > end) continue;
  if (['v8.compileModule', 'v8.evaluateModule', 'EvaluateScript', 'v8.compile', 'FunctionCall', 'ParseHTML', 'UpdateLayoutTree', 'Layout', 'Paint', 'PrePaint', 'ParseAuthorStyleSheet', 'MajorGC', 'MinorGC', 'v8.callFunction', 'TimerFire', 'EventDispatch', 'FireAnimationFrame', 'Commit', 'ResourceReceivedData'].includes(e.name)) kinds[e.name] = (kinds[e.name] || 0) + dur(e);
}
console.log(`main thread busy before first note: ${busy.toFixed(0)} ms in ${tasks.length} tasks; longest ${Math.max(0, ...tasks.map(dur)).toFixed(0)} ms`);
console.log('  by event (inclusive, overlapping):', Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(', '));
const fonts = ev.filter((e) => e.pid == renderer && e.name === 'ResourceSendRequest' && /\.(woff2?|ttf)/.test(e.args?.data?.url ?? '')).map((e) => `${short(e.args.data.url)}@${rel(e.ts)}`);
console.log('font requests:', fonts.join(', ') || 'none');
const req = ev.filter((e) => e.pid == renderer && e.name === 'ResourceSendRequest').map((e) => `${short(e.args?.data?.url)}@${rel(e.ts)}`);
console.log(`resource requests before first note: ${ev.filter((e) => e.pid == renderer && e.name === 'ResourceSendRequest' && e.ts <= end).length}; first 40:`, req.slice(0, 40).join(' '));
