// Keystroke-to-paint latency. Keys go through the real input pipeline (CDP Input.dispatchKeyEvent). For each
// key the page records event.timeStamp at keydown and the time just after the next frame was produced
// (rAF, then a message-channel task, which runs after the frame's paint has been committed).
// Env: PERF_DURING_INDEX=1 types into the restored note as soon as it renders on a cold start, before the index is ready.
const PROBE = `(() => {
  const r = (window.__keyLat = { samples: [], at: [], et: [] });
  const ch = new MessageChannel();
  let pending = [];
  ch.port1.onmessage = () => { const t = performance.now(); for (const s of pending) { r.samples.push(t - s); r.at.push(s); } pending = []; };
  window.addEventListener('keydown', (e) => {
    const ts = e.timeStamp;
    requestAnimationFrame(() => { pending.push(ts); ch.port2.postMessage(0); });
  }, true);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === 'keydown' || e.name === 'keypress') r.et.push([e.name, e.duration, e.processingEnd - e.processingStart]); }).observe({ type: 'event', durationThreshold: 16, buffered: false }); } catch {}
  return true;
})()`;

const stats = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1);
  return { n: s.length, median: q(0.5), p95: q(0.95), max: +s[s.length - 1].toFixed(1) };
};

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, cdp, env } = ctx;
  const duringIndex = env.PERF_DURING_INDEX === '1';
  await waitFor('!!(window.__perfObs && window.__perfObs.note !== undefined && window.__tessera)', 180000, 20);
  if (!duringIndex) await waitFor('!!(window.__perfObs.indexReady !== undefined)', 240000, 100);
  await evaluate(PROBE);
  const key = async () => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', text: 'a', unmodifiedText: 'a', windowsVirtualKeyCode: 65 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
  };
  const typeIn = async (label, path, line, keys = 60) => {
    if (path) {
      await evaluate(`window.__tessera.workspace.openFile(${JSON.stringify(path)}).then(() => true)`);
      await waitFor(`!!(window.__tessera.workspace.activeEditor() && window.__tessera.workspace.activeFile() === ${JSON.stringify(path)})`, 30000, 50);
      await sleep(1500);
    }
    const info = await evaluate(`(() => { const ed = window.__tessera.workspace.activeEditor(); const n = ed.lineCount(); const l = Math.min(${line}, n - 1); ed.setCursor({ line: l, ch: ed.getLine(l).length }); ed.scrollIntoView({ line: l, ch: 0 }, true); ed.focus(); return { lines: n, chars: ed.getValue().length, focus: ed.hasFocus(), indexReady: window.__perfObs.indexReady !== undefined, vis: document.visibilityState }; })()`);
    await sleep(duringIndex ? 0 : 800);
    await evaluate('(window.__keyLat.samples = [], window.__keyLat.at = [], window.__keyLat.et = [], true)');
    const t0 = Date.now();
    for (let i = 0; i < keys; i++) {
      await key();
      await sleep(70);
    }
    await sleep(300);
    const r = await evaluate('window.__keyLat');
    const indexReadyAfter = await evaluate('window.__perfObs.indexReady !== undefined');
    // Undo the typing so later cases and runs see the same files.
    await evaluate(`(() => { const ed = window.__tessera.workspace.activeEditor(); for (let i = 0; i < ${keys + 5}; i++) ed.undo(); return true; })()`);
    const ir = await evaluate('window.__perfObs.indexReady ?? null');
    const beforeIndex = ir == null ? r.samples : r.samples.filter((_, k) => r.at[k] < ir);
    const split = duringIndex ? { keysBeforeIndexReady: beforeIndex.length, latencyBeforeIndexReady: beforeIndex.length ? stats(beforeIndex) : null, indexReadyPageMs: ir, firstKeyPageMs: r.at[0] } : {};
    return { label, ...info, ...split, indexReadyAfter, typingMs: Date.now() - t0, latency: stats(r.samples), eventTimingKeydown: r.et.some((e) => e[0] === 'keydown') ? stats(r.et.filter((e) => e[0] === 'keydown').map((e) => e[1])) : null };
  };
  const out = [];
  if (duringIndex) {
    out.push(await typeIn('typical note while indexing (cold)', null, 8, 40));
    return { cases: out };
  }
  const typical = await evaluate('window.__tessera.workspace.activeFile()');
  out.push(await typeIn('typical note', typical, 8));
  out.push(await typeIn('10,000-line note', 'Big note.md', 5000));
  out.push(await typeIn('10,000-line paragraph', 'Long paragraph.md', 5002));
  out.push(await typeIn('typical note again', typical, 8));
  return { cases: out };
};
