// Main-process entry for benchmark builds (see build_perf_app.mjs). It records startup events, then loads the
// real main bundle unchanged. With TESSERA_PERF_SCENARIO set it runs that scenario module against the first
// window over Electron's built-in CDP client and writes JSON to TESSERA_PERF_OUT.
// Not part of the product: nothing under src/ or electron/ imports it.
const T_SHIM = Date.now();
const { app, BrowserWindow, contentTracing, powerSaveBlocker } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const env = process.env;
const perf = (globalThis.__perf = { t0: Number(env.TESSERA_PERF_T0) || null, shim: T_SHIM, events: [] });
const ev = (name, extra) => perf.events.push({ name, t: Date.now(), ...(extra || {}) });

// Keep the owner's tessera:// handler pointing at their installed app.
app.setAsDefaultProtocolClient = () => true;
// Never steal keyboard focus from the person using the machine.
BrowserWindow.prototype.show = function show() {
  // TESSERA_PERF_HIDDEN=1 keeps the window hidden, to measure what a user who switches away at launch gets.
  // A never-shown window still reports 'visible', so show it, then hide it as switching away would.
  const r = this.showInactive();
  if (env.TESSERA_PERF_HIDDEN === '1') setTimeout(() => !this.isDestroyed() && this.hide(), 50);
  return r;
};
if (env.TESSERA_PERF_FOREGROUND === '1') {
  // Interactive scenarios only: render at full rate even when other windows cover ours.
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-background-timer-throttling');
}
if (env.TESSERA_PERF_JSFLAGS) app.commandLine.appendSwitch('js-flags', env.TESSERA_PERF_JSFLAGS);

app.on('will-finish-launching', () => ev('will-finish-launching'));
app.on('ready', () => ev('app-ready'));

const TRACE_CATEGORIES = [
  'devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'v8.execute', 'blink.user_timing', 'loading',
  'toplevel', 'disabled-by-default-v8.compile', 'benchmark', 'gpu', 'navigation', 'blink',
];
let tracing = null;
// contentTracing writes Perfetto protobuf in this Electron; scenario runs trace over CDP as JSON instead (cdpTrace).
let cdpTrace = null;
if (env.TESSERA_PERF_TRACE && !env.TESSERA_PERF_SCENARIO) {
  tracing = new Promise((resolve) => {
    app.whenReady().then(() => contentTracing.startRecording({ included_categories: TRACE_CATEGORIES }).then(() => { ev('trace-started'); resolve(); }));
  });
}

const scenarioPath = env.TESSERA_PERF_SCENARIO;
let firstWindow = null;

app.on('browser-window-created', (_e, win) => {
  if (firstWindow) return;
  firstWindow = win;
  ev('window-created');
  win.once('ready-to-show', () => ev('ready-to-show'));
  win.once('show', () => ev('show'));
  const wc = win.webContents;
  wc.once('did-start-loading', () => ev('did-start-loading'));
  wc.once('dom-ready', () => ev('dom-ready'));
  wc.once('did-finish-load', () => ev('did-finish-load'));
  if (scenarioPath) {
    // Hold the first navigation until the page observer is registered; costs a few ms, recorded as events.
    let armed;
    const ready = new Promise((r) => (armed = r));
    const load = win.loadURL.bind(win);
    win.loadURL = (...a) => ready.then(() => { ev('navigation-released'); return load(...a); });
    // A blank document first, so a renderer exists and the observer script is registered before the app loads.
    // Startup times are reported from 'navigation-released', which excludes this step.
    const blank = load('about:blank').then(() => ev('blank-loaded'));
    startScenario(win, armed, blank).catch((err) => finish({ error: String(err && err.stack || err) }));
  }
});

// Installed before any page script runs. Records when shell pieces first appear, using the page clock.
const OBSERVER = `(() => {
  if (window.__perfObs) return;
  const r = (window.__perfObs = { longtasks: [], lcp: null });
  const now = () => performance.now();
  const sel = { shell: '.ws-root', explorer: '.fx-row', note: '.cm-content .cm-line', startScreen: '.start-screen, .boot' };
  const check = () => {
    for (const [k, s] of Object.entries(sel)) if (r[k] === undefined && document.querySelector(s)) r[k] = now();
    if (r.app === undefined && window.__tessera) {
      r.app = now();
      window.__tessera.metadata.ready.then(() => (r.indexReady = now()));
    }
    return r.shell !== undefined && r.explorer !== undefined && r.note !== undefined && r.app !== undefined;
  };
  r.installedAt = now();
  const mo = new MutationObserver(() => { if (check()) mo.disconnect(); });
  const arm = () => mo.observe(document.documentElement, { childList: true, subtree: true });
  if (check()) return;
  if (document.documentElement) arm(); else document.addEventListener('readystatechange', arm, { once: true });
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) r.longtasks.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: 'longtask', buffered: true }); } catch {}
  try { new PerformanceObserver((l) => { const e = l.getEntries().at(-1); r.lcp = e ? Math.round(e.startTime) : r.lcp; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch {}
})();`;

function makeCdp(wc) {
  const dbg = wc.debugger;
  const listeners = new Set();
  dbg.on('message', (_e, method, params, sessionId) => {
    for (const fn of listeners) fn(method, params, sessionId);
  });
  return {
    send: (method, params = {}, sessionId) => dbg.sendCommand(method, params, sessionId),
    on: (fn) => listeners.add(fn),
    off: (fn) => listeners.delete(fn),
  };
}

let finished = false;
async function finish(result) {
  if (finished) return;
  finished = true;
  if (cdpTrace) {
    try {
      await cdpTrace();
    } catch (err) {
      ev('trace-failed', { err: String(err) });
    }
  }
  if (tracing && env.TESSERA_PERF_TRACE) {
    try {
      await tracing;
      const p = await contentTracing.stopRecording(env.TESSERA_PERF_TRACE);
      ev('trace-written', { path: p });
    } catch (err) {
      ev('trace-failed', { err: String(err) });
    }
  }
  const out = { ...result, perf };
  if (env.TESSERA_PERF_OUT) fs.writeFileSync(env.TESSERA_PERF_OUT, JSON.stringify(out, null, 1));
  else console.log(JSON.stringify(out));
  if (env.TESSERA_PERF_KEEP !== '1') app.exit(0);
}

async function startScenario(win, armed, blank) {
  const wc = win.webContents;
  wc.debugger.attach('1.3');
  const cdp = makeCdp(wc);
  // Sent without awaiting in between so the script is registered before main.ts calls loadURL's navigation commits.
  // Before the first navigation there is no renderer, so these may not resolve until loadURL runs. Release
  // the navigation once they resolve or after 300 ms, whichever comes first; the event log says which.
  await blank;
  const registered = Promise.all([cdp.send('Page.enable'), cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: OBSERVER })]).then(() => ev('observer-registered'));
  if (env.TESSERA_PERF_TRACE) {
    await cdp.send('Tracing.start', { traceConfig: { includedCategories: TRACE_CATEGORIES }, transferMode: 'ReturnAsStream', streamFormat: 'json' });
    ev('trace-started');
    cdpTrace = async () => {
      const done = new Promise((resolve) => cdp.on((method, params) => method === 'Tracing.tracingComplete' && resolve(params.stream)));
      await cdp.send('Tracing.end');
      const stream = await done;
      const fd = fs.openSync(env.TESSERA_PERF_TRACE, 'w');
      for (;;) {
        const chunk = await cdp.send('IO.read', { handle: stream, size: 1 << 20 });
        fs.writeSync(fd, chunk.base64Encoded ? Buffer.from(chunk.data, 'base64') : chunk.data);
        if (chunk.eof) break;
      }
      fs.closeSync(fd);
      await cdp.send('IO.close', { handle: stream });
      ev('trace-written');
    };
  }
  await Promise.race([registered, new Promise((r) => setTimeout(() => { ev('observer-register-timeout'); r(); }, 2000))]);
  armed();
  // Workers (metadata indexer, search, graph layout) are separate CDP targets inside the renderer process.
  const workers = new Map();
  cdp.on((method, params) => {
    if (method === 'Target.attachedToTarget') {
      workers.set(params.sessionId, { url: params.targetInfo.url, type: params.targetInfo.type, at: Date.now() });
      cdp.send('Runtime.runIfWaitingForDebugger', {}, params.sessionId).catch(() => {});
    } else if (method === 'Target.detachedFromTarget') workers.delete(params.sessionId);
  });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  if (env.TESSERA_PERF_FOREGROUND === '1') {
    powerSaveBlocker.start('prevent-app-suspension');
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  }
  const evaluate = async (expression, sessionId, timeoutMs = 120000) => {
    // A context destroyed mid-navigation can leave the reply pending forever, so race a timer.
    let t;
    const r = await Promise.race([
      cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId),
      new Promise((_, rej) => (t = setTimeout(() => rej(new Error(`evaluate timed out: ${expression.slice(0, 80)}`)), timeoutMs))),
    ]).finally(() => clearTimeout(t));
    if (r.exceptionDetails) throw new Error(`evaluate failed: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (expression, timeoutMs = 120000, every = 50) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const v = await evaluate(expression, undefined, 5000).catch(() => null);
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${expression}`);
      await sleep(every);
    }
  };
  const pidsOfTree = () => {
    const out = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,command=']).toString();
    const rows = out.split('\n').filter(Boolean).map((l) => {
      const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
      return m && { pid: +m[1], ppid: +m[2], rssKb: +m[3], cmd: m[4] };
    }).filter(Boolean);
    const tree = new Set([process.pid]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of rows) if (!tree.has(r.pid) && tree.has(r.ppid)) { tree.add(r.pid); grew = true; }
    }
    return rows.filter((r) => tree.has(r.pid));
  };
  /** Physical footprint per process from macOS `footprint`, in MB. */
  const footprint = (pids) => {
    const res = {};
    for (const pid of pids) {
      try {
        const txt = execFileSync('footprint', ['-p', String(pid)], { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
        const m = txt.match(/Footprint:\s+([\d.]+)\s+(KB|MB|GB)/);
        if (m) res[pid] = +m[1] * (m[2] === 'GB' ? 1024 : m[2] === 'KB' ? 1 / 1024 : 1);
      } catch {
        res[pid] = null;
      }
    }
    return res;
  };
  const gcAll = async () => {
    await cdp.send('HeapProfiler.collectGarbage').catch(() => {});
    for (const sid of workers.keys()) await cdp.send('HeapProfiler.collectGarbage', {}, sid).catch(() => {});
  };
  const heaps = async () => {
    const out = { renderer: await cdp.send('Runtime.getHeapUsage') };
    for (const [sid, w] of workers) {
      try {
        out[`${w.type}:${path.basename(w.url).replace(/-[\w-]{8}\.js$/, '')}:${sid.slice(0, 6)}`] = await cdp.send('Runtime.getHeapUsage', {}, sid);
      } catch {
        // Worker went away.
      }
    }
    for (const k of Object.keys(out)) out[k] = { usedMB: +(out[k].usedSize / 1048576).toFixed(1), totalMB: +(out[k].totalSize / 1048576).toFixed(1) };
    return out;
  };
  const metrics = async ({ gc = true } = {}) => {
    if (gc) {
      await gcAll();
      await sleep(500);
      await gcAll();
    }
    const appMetrics = app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, serviceName: m.serviceName, name: m.name, workingSetMB: +(m.memory.workingSetSize / 1024).toFixed(1), privateMB: m.memory.privateBytes ? +(m.memory.privateBytes / 1024).toFixed(1) : null, cpu: m.cpu.percentCPUUsage }));
    const fp = footprint(appMetrics.map((m) => m.pid));
    for (const m of appMetrics) m.footprintMB = fp[m.pid] == null ? null : +fp[m.pid].toFixed(1);
    const main = process.memoryUsage();
    const dom = await cdp.send('Memory.getDOMCounters').catch(() => null);
    return {
      at: Date.now(),
      appMetrics,
      totals: {
        workingSetMB: +appMetrics.reduce((s, m) => s + m.workingSetMB, 0).toFixed(1),
        footprintMB: +appMetrics.reduce((s, m) => s + (m.footprintMB ?? 0), 0).toFixed(1),
      },
      mainProcess: { rssMB: +(main.rss / 1048576).toFixed(1), heapUsedMB: +(main.heapUsed / 1048576).toFixed(1), externalMB: +(main.external / 1048576).toFixed(1) },
      heaps: await heaps(),
      dom,
    };
  };
  const ctx = { app, win, wc, cdp, evaluate, waitFor, sleep, metrics, heaps, gcAll, footprint, pidsOfTree, workers, perf, ev, env, finish };
  const scenario = require(path.resolve(scenarioPath));
  const timeout = Number(env.TESSERA_PERF_TIMEOUT_MS || 300000);
  const timer = setTimeout(() => finish({ error: `scenario timed out after ${timeout} ms` }), timeout);
  try {
    const result = await scenario.run(ctx);
    clearTimeout(timer);
    await finish({ ok: true, result });
  } catch (err) {
    clearTimeout(timer);
    await finish({ error: String(err && err.stack || err) });
  }
}

// Passive mode: no debugger, no observer, no held navigation. Records main-process events only, then exits.
if (!scenarioPath && env.TESSERA_PERF_PASSIVE_MS) {
  app.whenReady().then(() => setTimeout(() => finish({ ok: true, result: { passive: true } }), Number(env.TESSERA_PERF_PASSIVE_MS)));
}

ev('shim-loaded');
require('./main.cjs');
ev('main-required');
