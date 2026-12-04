// CPU profile of the renderer main thread while typing 20 keys into a note (default: the 10,000-line paragraph).
// Writes the raw .cpuprofile to PERF_PROFILE_OUT; summarize with cpuprofile_summary.mjs. Run with --foreground.
const fs = require('node:fs');

exports.run = async (ctx) => {
  const { evaluate, waitFor, sleep, cdp, env } = ctx;
  const path = env.PERF_NOTE || 'Long paragraph.md';
  const line = Number(env.PERF_LINE || 5002);
  await waitFor('!!(window.__perfObs && window.__perfObs.indexReady !== undefined)', 240000, 100);
  await evaluate(`window.__tessera.workspace.openFile(${JSON.stringify(path)}).then(() => true)`);
  await sleep(3000);
  await evaluate(`(() => { const ed = window.__tessera.workspace.activeEditor(); ed.setCursor({ line: ${line}, ch: ed.getLine(${line}).length }); ed.scrollIntoView({ line: ${line}, ch: 0 }, true); ed.focus(); return true; })()`);
  await sleep(1500);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  for (let i = 0; i < 20; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', text: 'a', windowsVirtualKeyCode: 65 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
    await sleep(150);
  }
  await sleep(500);
  const { profile } = await cdp.send('Profiler.stop');
  fs.writeFileSync(env.PERF_PROFILE_OUT, JSON.stringify(profile));
  return { nodes: profile.nodes.length, samples: profile.samples.length };
};
