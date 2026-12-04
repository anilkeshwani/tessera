// Vault operations on a vault made with make_perf_vault.mjs --bulk 5000: rename a note with 500 backlinks, move a
// 5,000-note folder while typing, and an external change to 1,000 files. Records duration, frame gaps and
// keystroke latency during each. Run with --foreground.
const fs = require('node:fs');
const path = require('node:path');

const PROBE = `(() => {
  const r = (window.__ops = { frames: [], keys: [], on: true });
  const loop = (t) => { if (r.on) { r.frames.push(t); requestAnimationFrame(loop); } };
  requestAnimationFrame(loop);
  const ch = new MessageChannel();
  let pending = [];
  ch.port1.onmessage = () => { const t = performance.now(); for (const s of pending) r.keys.push([s, t - s]); pending = []; };
  window.addEventListener('keydown', (e) => { const ts = e.timeStamp; requestAnimationFrame(() => { pending.push(ts); ch.port2.postMessage(0); }); }, true);
  return true;
})()`;

const window_ = (frames, a, b) => {
  const f = frames.filter((t) => t >= a && t <= b);
  let worst = 0, over50 = 0;
  for (let i = 1; i < f.length; i++) { const g = f[i] - f[i - 1]; worst = Math.max(worst, g); if (g > 50) over50++; }
  return { worstFrameGapMs: +worst.toFixed(0), gapsOver50ms: over50 };
};
const lat = (keys, a, b) => {
  const xs = keys.filter(([s]) => s >= a && s <= b).map(([, d]) => d).sort((x, y) => x - y);
  if (!xs.length) return null;
  return { n: xs.length, median: +xs[Math.floor(xs.length / 2)].toFixed(1), max: +xs[xs.length - 1].toFixed(1) };
};

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, cdp, env } = ctx;
  const vault = env.TESSERA_TEST_VAULT;
  await waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined)', 300000, 100);
  await sleep(5000);
  await evaluate(PROBE);
  await evaluate('(() => { const ed = window.__tessera.workspace.activeEditor(); ed.setCursor({ line: 8, ch: 0 }); ed.focus(); return true; })()');
  const typeWhile = async (promiseExpr, keys) => {
    const t0 = await evaluate('performance.now()');
    await evaluate(`(window.__opDone = null, window.__opErr = null, (${promiseExpr}).then((v) => (window.__opDone = { v, t: performance.now() }), (e) => (window.__opErr = String(e))), true)`);
    for (let i = 0; i < keys; i++) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'b', code: 'KeyB', text: 'b', windowsVirtualKeyCode: 66 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'b', code: 'KeyB', windowsVirtualKeyCode: 66 });
      await sleep(100);
    }
    await waitFor('!!(window.__opDone || window.__opErr)', 240000, 50);
    const done = await evaluate('window.__opDone && window.__opDone.t');
    const err = await evaluate('window.__opErr');
    return { t0, done, err, result: await evaluate('window.__opDone && window.__opDone.v') };
  };
  const out = {};

  // 1. Rename the hub (500 backlinks); link rewrites included.
  {
    const r = await typeWhile('window.__tessera.files.rename("Hub target.md", "Hub renamed.md")', 10);
    await evaluate('window.__tessera.metadata.idle ? window.__tessera.metadata.idle() : true');
    const tIdle = await evaluate('performance.now()');
    const back = await evaluate('window.__tessera.metadata.backlinks("Hub renamed.md").length');
    const o = await evaluate('window.__ops');
    out.renameHub = { ms: Math.round(r.done - r.t0), toMetadataIdleMs: Math.round(tIdle - r.t0), filesRewritten: r.result, backlinksAfter: back, err: r.err, ...window_(o.frames, r.t0, r.done), typing: lat(o.keys, r.t0, r.done + 500) };
  }
  await sleep(3000);

  // 2. Move a 5,000-note folder while typing.
  {
    await evaluate('window.__tessera.vault.createFolder ? window.__tessera.vault.createFolder("Moved").then(() => true, () => true) : true');
    await sleep(1000);
    const r = await typeWhile('window.__tessera.files.rename("Bulk", "Moved/Bulk")', 40);
    await evaluate('window.__tessera.metadata.idle ? window.__tessera.metadata.idle() : true');
    const tIdle = await evaluate('performance.now()');
    const o = await evaluate('window.__ops');
    const moved = await evaluate('window.__tessera.vault.files().filter((f) => f.path.startsWith("Moved/Bulk/")).length');
    out.moveFolder = { ms: r.done ? Math.round(r.done - r.t0) : null, toMetadataIdleMs: Math.round(tIdle - r.t0), filesRewritten: r.result, movedEntries: moved, err: r.err, ...window_(o.frames, r.t0, tIdle), typing: lat(o.keys, r.t0, tIdle) };
  }
  await sleep(5000);

  // 3. External change: append a tag to 1,000 notes from outside the renderer, then wait until the index has them.
  {
    const all = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.')) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.md') && !p.includes('/Moved/')) all.push(p); } };
    walk(vault);
    const pick = all.slice(0, 1000);
    const t0 = await evaluate('performance.now()');
    for (const p of pick) fs.appendFileSync(p, '\n#extchange\n');
    const tWritten = await evaluate('performance.now()');
    for (let i = 0; i < 20; i++) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', text: 'c', windowsVirtualKeyCode: 67 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67 });
      await sleep(100);
    }
    await waitFor('window.__tessera.metadata.filesWithTag("extchange").length >= 1000', 120000, 50);
    const tIndexed = await evaluate('performance.now()');
    const s0 = await evaluate('performance.now()');
    const hits = await evaluate('window.__tessera.search.search("extchange").then((r) => r.length)');
    const tSearch = await evaluate('performance.now()');
    const o = await evaluate('(window.__ops.on = false, window.__ops)');
    out.externalChange = { files: pick.length, writeMs: Math.round(tWritten - t0), toIndexedMs: Math.round(tIndexed - t0), searchHits: hits, searchMs: Math.round(tSearch - s0), ...window_(o.frames, t0, tIndexed), typing: lat(o.keys, t0, tIndexed) };
  }
  return out;
};
