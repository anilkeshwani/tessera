import type { CDPSession, Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { budgetMs } from '../timingBudget';
import { expect, ORIGIN, test } from './harness';

// Measures startup and interaction cost on a synthetic 10,000-note vault and prints a table.
// Tagged @perf so the default run can skip it: `npx playwright test --grep-invert @perf`.
// Run it outside the command sandbox (TESSERA_SANDBOX=1 forces single-process Chromium,
// which runs workers on the page thread and invalidates the timings).

const NOTES = 10_000;
const VAULT_ID = 'perf-vault';
const VAULT_NAME = 'Perf vault';
const HUB = 'Hub target.md';
const BIG = 'Big note.md';
const RARE = 'zyzzyvaquux';
const TAG_COUNT = 3000;
const HUB_LINKS = 500;

/** Budgets from the performance brief, in ms. */
const BUDGET: Record<string, number> = {
  'shell first paint after scripts': 300,
  'explorer interactive': 1000,
  'index ready (warm)': 1500,
  'longest startup task': 100,
  'switcher keystroke (max)': 16,
  'search "lorem"': 200,
  [`search "${RARE}"`]: 200,
  'open note': 100,
  'typing (dispatch + layout, p95)': 8,
};

const LIB = readFileSync(join(process.cwd(), 'scripts/synthetic_vault_lib.mjs'), 'utf8').replace(/^export /gm, '');

/** Runs in a dedicated worker: generates the vault and writes it to OPFS with sync access handles. */
const SEED_WORKER = `
${LIB}
onmessage = async (ev) => {
  const { id, count, hub, big, rare, tagCount, hubLinks } = ev.data;
  const files = generateVault(count, 7);
  for (let i = 0; i < files.length; i++) {
    let extra = '\\n#tag/t' + (i % tagCount) + '\\n';
    if (i < hubLinks) extra += 'See [[' + hub.slice(0, -3) + ']] for the hub.\\n';
    if (i === 1234) extra += 'A rare word: ' + rare + '.\\n';
    files[i].text += extra;
  }
  files.push({ path: hub, text: '# Hub\\n\\nEvery early note links here.\\n' });
  const lines = [];
  // Ordinary structure: headings, short paragraphs, lists and blank lines. One 10,000-line paragraph
  // would make Lezer re-parse the whole paragraph's inline content on every keystroke.
  for (let i = 0; lines.length < 10000; i++) {
    if (i % 20 === 0) lines.push('## Section ' + i, '');
    else if (i % 7 === 0) lines.push('- item ' + i + ' with [[Missing note]] and #tag/t' + (i % 50), '- second item **bold** text', '');
    else lines.push('Line ' + i + ' lorem ipsum dolor sit amet, *consectetur* adipiscing elit.', 'More text on line ' + i + ' with \`code\`.', '');
  }
  files.push({ path: big, text: '# Big note\\n\\n' + lines.join('\\n') + '\\n' });
  const top = await navigator.storage.getDirectory();
  const vaults = await top.getDirectoryHandle('vaults', { create: true });
  try { await vaults.removeEntry(id, { recursive: true }); } catch {}
  const root = await vaults.getDirectoryHandle(id, { create: true });
  const dirs = new Map([['', root]]);
  const dirOf = async (p) => {
    if (dirs.has(p)) return dirs.get(p);
    const i = p.lastIndexOf('/');
    const parent = await dirOf(i < 0 ? '' : p.slice(0, i));
    const d = await parent.getDirectoryHandle(p.slice(i + 1), { create: true });
    dirs.set(p, d);
    return d;
  };
  const enc = new TextEncoder();
  for (const f of files) {
    const i = f.path.lastIndexOf('/');
    const dir = await dirOf(i < 0 ? '' : f.path.slice(0, i));
    const fh = await dir.getFileHandle(f.path.slice(i + 1), { create: true });
    const h = await fh.createSyncAccessHandle();
    h.truncate(0);
    h.write(enc.encode(f.text), { at: 0 });
    h.flush();
    h.close();
  }
  postMessage({ written: files.length, sample: files.slice(0, 3).map((f) => f.path) });
};
`;

/** Installed before any page script: records long tasks, shell and explorer paint, and worker URLs. */
function initScript() {
  const w = window as any;
  const perf = (w.__perf = { longtasks: [] as { start: number; dur: number }[], shellAt: 0, shellPaint: 0, explorerAt: 0, explorerPaint: 0, workers: [] as string[] });
  try {
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) perf.longtasks.push({ start: e.startTime, dur: e.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {
    // No long task API: the table shows zero.
  }
  const NativeWorker = w.Worker;
  w.Worker = function (this: unknown, url: string | URL, opts?: WorkerOptions) {
    perf.workers.push(String(url));
    return new NativeWorker(url, opts);
  } as unknown as typeof Worker;
  w.Worker.prototype = NativeWorker.prototype;
  const painted = (set: (t: number) => void) => requestAnimationFrame(() => setTimeout(() => set(performance.now()), 0));
  const mo = new MutationObserver(() => {
    if (!perf.shellAt && document.querySelector('.ws-root')) {
      perf.shellAt = performance.now();
      painted((t) => (perf.shellPaint = t));
    }
    if (!perf.explorerAt && document.querySelector('.fx-row')) {
      perf.explorerAt = performance.now();
      painted((t) => (perf.explorerPaint = t));
    }
    if (perf.shellAt && perf.explorerAt) mo.disconnect();
  });
  mo.observe(document, { childList: true, subtree: true });
}

interface Startup {
  mainStart: number;
  shellPaint: number;
  explorerPaint: number;
  indexReady: number;
  longest: number;
  longCount: number;
  marks: Record<string, number>;
  stats: { workerParsed: number; mainThreadParsed: number; restored: number };
}

async function boot(page: Page): Promise<Startup> {
  await page.waitForSelector('.ws-root', { timeout: 60_000 });
  await page.waitForFunction(() => performance.getEntriesByName('tessera:index-ready').length > 0, null, { timeout: 120_000, polling: 50 });
  await page.waitForTimeout(500);
  return page.evaluate(() => {
    const p = (window as any).__perf;
    const at = (n: string) => performance.getEntriesByName(`tessera:${n}`)[0]?.startTime ?? NaN;
    const marks: Record<string, number> = {};
    for (const m of performance.getEntriesByType('mark')) if (m.name.startsWith('tessera:')) marks[m.name.slice(8)] = Math.round(m.startTime);
    const ready = at('index-ready');
    const startup = p.longtasks.filter((t: { start: number }) => t.start <= ready + 200);
    return {
      mainStart: at('main-start'),
      shellPaint: p.shellPaint,
      explorerPaint: p.explorerPaint,
      indexReady: ready,
      longest: Math.max(0, ...startup.map((t: { dur: number }) => t.dur)),
      longCount: startup.length,
      marks,
      stats: { ...(window as any).__tessera.metadata.stats },
    };
  });
}

const PROFILE = !!process.env.PERF_PROFILE;

/** With PERF_PROFILE=1, samples the page's main thread; use an unminified build (`vite build --minify false`). */
async function startProfile(cdp: CDPSession): Promise<void> {
  if (!PROFILE) return;
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 250 });
  await cdp.send('Profiler.start');
}

async function stopProfile(cdp: CDPSession, label: string): Promise<void> {
  if (!PROFILE) return;
  const { profile } = await cdp.send('Profiler.stop');
  if (process.env.PERF_PROFILE_DIR) {
    mkdirSync(process.env.PERF_PROFILE_DIR, { recursive: true });
    writeFileSync(join(process.env.PERF_PROFILE_DIR, `${label.replaceAll(' ', '-')}.cpuprofile`), JSON.stringify(profile));
  }
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map<string, number>();
  const deltas = profile.timeDeltas ?? [];
  (profile.samples ?? []).forEach((id, i) => {
    const f = byId.get(id)!.callFrame;
    const key = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
    self.set(key, (self.get(key) ?? 0) + (deltas[i] ?? 0) / 1000);
  });
  const top = [...self].sort((a, b) => b[1] - a[1]).slice(0, 25);
  console.log(`profile ${label}:\n` + top.map(([k, ms]) => `  ${ms.toFixed(1).padStart(8)} ms  ${k}`).join('\n'));
}

async function heapMB(cdp: CDPSession): Promise<number> {
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const { usedSize } = await cdp.send('Runtime.getHeapUsage');
  return usedSize / 1048576;
}

async function persistedCount(page: Page): Promise<number> {
  return page.evaluate(
    (name) =>
      new Promise<number>((resolve) => {
        const req = indexedDB.open(`tessera-metadata:${name}`);
        req.onerror = () => resolve(-1);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('files')) return resolve(0), db.close();
          const c = db.transaction('files').objectStore('files').count();
          c.onsuccess = () => (resolve(c.result), db.close());
          c.onerror = () => (resolve(-1), db.close());
        };
      }),
    VAULT_NAME,
  );
}

test('large vault performance @perf', { tag: '@perf' }, async ({ app: page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop only');
  test.setTimeout(600_000);
  const rows: [string, number, string?][] = [];
  const row = (name: string, ms: number, note?: string) => {
    rows.push([name, ms, note]);
    console.log(`  ${name}: ${ms.toFixed(1)}${note ? ` (${note})` : ''}`);
  };

  // Seed from a blank same-origin page so the app does not boot while files are written.
  await page.route(`${ORIGIN}/__seed`, (r) => r.fulfill({ body: '<!doctype html><title>seed</title>', contentType: 'text/html' }));
  await page.goto(`${ORIGIN}/__seed`);
  const t0 = Date.now();
  const seeded = await page.evaluate(
    ({ src, args }) =>
      new Promise<{ written: number }>((resolve, reject) => {
        const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        w.onmessage = (e) => resolve(e.data);
        w.onerror = (e) => reject(new Error(e.message));
        w.postMessage(args);
      }),
    { src: SEED_WORKER, args: { id: VAULT_ID, count: NOTES, hub: HUB, big: BIG, rare: RARE, tagCount: TAG_COUNT, hubLinks: HUB_LINKS } },
  );
  console.log(`seeded ${seeded.written} files in ${Date.now() - t0} ms`);
  await page.evaluate(
    ([id, name]) => localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id, name, lastOpened: 0 }], lastOpenedId: id })),
    [VAULT_ID, VAULT_NAME],
  );
  await context.addInitScript(initScript);
  const cdp = await context.newCDPSession(page);

  // Cold start: nothing persisted yet.
  await startProfile(cdp);
  await page.goto(`${ORIGIN}/`);
  const cold = await boot(page);
  await stopProfile(cdp, 'cold start');
  expect(cold.stats.restored).toBe(0);
  // A warm start has nothing to parse and starts no indexer worker, so check the cold load here.
  const coldWorkerUrls: string[] = await page.evaluate(() => (window as any).__perf.workers);
  row('cold: shell first paint after scripts', cold.shellPaint - cold.mainStart);
  row('cold: explorer interactive', cold.explorerPaint);
  row('cold: index ready', cold.indexReady);
  row('cold: longest startup task', cold.longest, `${cold.longCount} tasks over 50 ms`);
  row('heap after cold indexing (MB)', await heapMB(cdp));
  console.log('cold marks', JSON.stringify(cold.marks));

  // Wait until the persisted cache holds every note, so the second load is provably warm.
  const md = NOTES + 2;
  await expect.poll(() => persistedCount(page), { timeout: 120_000, intervals: [500] }).toBeGreaterThanOrEqual(md);

  await startProfile(cdp);
  await page.goto(`${ORIGIN}/`);
  const warm = await boot(page);
  await stopProfile(cdp, 'warm start');
  expect(warm.stats.restored).toBeGreaterThanOrEqual(md);
  expect(warm.stats.workerParsed + warm.stats.mainThreadParsed).toBe(0);
  row('shell first paint after scripts', warm.shellPaint - warm.mainStart);
  row('explorer interactive', warm.explorerPaint);
  row('index ready (warm)', warm.indexReady);
  row('longest startup task', warm.longest, `${warm.longCount} tasks over 50 ms`);
  console.log('warm marks', JSON.stringify(warm.marks));
  row('heap after warm indexing (MB)', await heapMB(cdp));

  // The parse and search workers must really be workers.
  const workerUrls: string[] = await page.evaluate(() => (window as any).__perf.workers);
  expect(coldWorkerUrls.some((u) => /indexer\.worker/.test(u))).toBe(true);
  expect(workerUrls.some((u) => /indexer\.worker/.test(u))).toBe(false);
  expect(workerUrls.some((u) => /search\.worker/.test(u))).toBe(true);
  expect(page.workers().length).toBeGreaterThanOrEqual(1);
  expect(cold.stats.mainThreadParsed).toBe(0);
  expect(cold.stats.workerParsed).toBeGreaterThanOrEqual(md);

  // Search: the first query after a warm start also loads text the metadata pass did not deliver.
  const search = (q: string) =>
    page.evaluate(async (q) => {
      const t = performance.now();
      const r = await (window as any).__tessera.search.search(q);
      return { ms: performance.now() - t, n: r.length };
    }, q);
  const first = await search('lorem');
  row('search "lorem" (first after warm start)', first.ms, `${first.n} results`);
  const common = await search('lorem');
  row('search "lorem"', common.ms, `${common.n} results`);
  const rare = await search(RARE);
  expect(rare.n).toBe(1);
  row(`search "${RARE}"`, rare.ms, `${rare.n} result`);
  expect(await page.evaluate(() => (window as any).__tessera.search.stats.backend)).toBe('worker');

  // Quick switcher and command palette.
  const picker = async (command: string, query: string) =>
    page.evaluate(
      async ({ command, query }) => {
        const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        const app = (window as any).__tessera;
        const t = performance.now();
        app.commands.execute(command);
        while (!document.querySelector('.suggest-item')) await new Promise((r) => requestAnimationFrame(r));
        await frame();
        const open = performance.now() - t;
        const input = document.querySelector<HTMLInputElement>('.suggest-input')!;
        const keys: number[] = [];
        const filtering: number[] = [];
        for (const c of query) {
          const k = performance.now();
          input.value += c;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          document.body.getBoundingClientRect();
          keys.push(performance.now() - k);
          filtering.push(parseFloat(document.querySelector('.suggest-timing')?.textContent ?? 'NaN'));
          await frame();
        }
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await frame();
        keys.sort((a, b) => a - b);
        filtering.sort((a, b) => a - b);
        return { open, max: keys[keys.length - 1], median: keys[keys.length >> 1], filterMax: filtering[filtering.length - 1], filterMedian: filtering[filtering.length >> 1] };
      },
      { command, query },
    );
  await startProfile(cdp);
  const sw = await picker('switcher:open', 'lorem ips 12');
  await stopProfile(cdp, 'quick switcher');
  await page.keyboard.press('Escape');
  row('switcher open', sw.open);
  row('switcher keystroke (max)', sw.max, `median ${sw.median.toFixed(1)}`);
  row('switcher filtering (max)', sw.filterMax, `median ${sw.filterMedian.toFixed(1)}`);
  const cp = await picker('command-palette:open', 'toggle');
  await page.keyboard.press('Escape');
  row('command palette open', cp.open);
  row('palette keystroke (max)', cp.max);

  // File explorer: expand every folder, then scroll through the tree.
  const fx = await page.evaluate(async () => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const app = (window as any).__tessera;
    app.workspace.revealPane('file-explorer');
    await frame();
    const btn = [...document.querySelectorAll<HTMLElement>('.fx-toolbar button')].find((b) => /Expand all|Collapse all/.test(b.getAttribute('aria-label') ?? ''));
    if (btn?.getAttribute('aria-label') === 'Collapse all') {
      btn.click();
      await frame();
    }
    const t = performance.now();
    btn!.click();
    document.body.getBoundingClientRect();
    const sync = performance.now() - t;
    await frame();
    const expand = performance.now() - t;
    const list = document.querySelector<HTMLElement>('.fx-list')!;
    const gaps: number[] = [];
    let last = performance.now();
    for (let i = 0; i < 90; i++) {
      list.scrollTop += 600;
      await new Promise((r) => requestAnimationFrame(r));
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }
    gaps.sort((a, b) => a - b);
    return { sync, expand, p95: gaps[Math.floor(gaps.length * 0.95)], height: list.scrollHeight };
  });
  row('explorer expand all', fx.expand, `sync ${fx.sync.toFixed(1)}`);
  row('explorer scroll frame (p95)', fx.p95, `${Math.round(fx.height / 28)} rows`);

  // Opening notes, switching tabs and typing.
  const files: string[] = await page.evaluate(() => (window as any).__tessera.vault.markdownFiles().map((f: { path: string }) => f.path));
  const notes = files.filter((f) => f !== HUB && f !== BIG);
  const openNote = (path: string, target = 'current') =>
    page.evaluate(
      async ({ path, target }) => {
        const app = (window as any).__tessera;
        const title = path.slice(path.lastIndexOf('/') + 1, -3);
        const t = performance.now();
        await app.workspace.openFile(path, { target });
        for (;;) {
          const active = [...document.querySelectorAll<HTMLElement>('.cm-content')].find((c) => c.offsetParent && c.textContent!.includes(title));
          if (active) break;
          await new Promise((r) => requestAnimationFrame(r));
        }
        return performance.now() - t;
      },
      { path, target },
    );
  await startProfile(cdp);
  row('first note open', await openNote(notes[10]));
  const opens: number[] = [];
  for (const p of notes.slice(20, 25)) opens.push(await openNote(p));
  opens.sort((a, b) => a - b);
  row('open note', opens[2], `median of 5, max ${opens[4].toFixed(0)}`);
  await stopProfile(cdp, 'note open');
  await openNote(notes[30], 'tab');
  const tabSwitch = await page.evaluate(async (title) => {
    const app = (window as any).__tessera;
    const leaves = app.workspace.leaves();
    const t = performance.now();
    app.workspace.setActiveLeaf(leaves[0]);
    for (;;) {
      const c = [...document.querySelectorAll<HTMLElement>('.cm-content')].find((c) => c.offsetParent && c.textContent!.includes(title));
      if (c) break;
      await new Promise((r) => requestAnimationFrame(r));
    }
    return performance.now() - t;
  }, notes[24].slice(notes[24].lastIndexOf('/') + 1, -3));
  row('switch tab', tabSwitch);

  await openNote(BIG);
  await startProfile(cdp);
  const typing = await page.evaluate(async () => {
    const view = (window as any).__tessera.workspace.activeEditor().cm;
    view.focus();
    view.dispatch({ selection: { anchor: Math.floor(view.state.doc.length / 2) }, scrollIntoView: true });
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      const t = performance.now();
      view.dispatch(view.state.replaceSelection('x'), { userEvent: 'input.type' } as never);
      view.contentDOM.getBoundingClientRect();
      document.body.offsetHeight;
      times.push(performance.now() - t);
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    }
    times.sort((a, b) => a - b);
    return { max: times[times.length - 1], median: times[times.length >> 1], p95: times[Math.floor(times.length * 0.95)] };
  });
  await stopProfile(cdp, 'typing');
  row('typing (dispatch + layout, p95)', typing.p95, `median ${typing.median.toFixed(2)}, max ${typing.max.toFixed(1)}`);
  // Real key presses: key event to the end of the next frame, includes waiting for vsync.
  const keyToFrame = await page.evaluate(() => {
    const w = window as any;
    w.__keys = [];
    window.addEventListener('keydown', (e) => {
      const t = e.timeStamp;
      requestAnimationFrame(() => setTimeout(() => w.__keys.push(performance.now() - t), 0));
    }, true);
  }).then(async () => {
    for (let i = 0; i < 20; i++) await page.keyboard.press('y');
    await page.waitForTimeout(100);
    return page.evaluate(() => {
      const k = ((window as any).__keys as number[]).sort((a, b) => a - b);
      return { median: k[k.length >> 1], max: k[k.length - 1] };
    });
  });
  row('typing (key to next frame, median)', keyToFrame.median, `max ${keyToFrame.max.toFixed(1)}`);

  // Backlinks pane following a tab switch to a note with 500 backlinks.
  const bl = await page.evaluate(async ({ hub, notePath }) => {
    const app = (window as any).__tessera;
    app.workspace.revealPane('backlinks');
    await app.workspace.openFile(notePath);
    await new Promise((r) => setTimeout(r, 300));
    const leaf = await app.workspace.openFile(hub, { target: 'tab' });
    await new Promise((r) => setTimeout(r, 300));
    await app.workspace.openFile(notePath, { target: 'tab' });
    await new Promise((r) => setTimeout(r, 300));
    const t = performance.now();
    app.workspace.setActiveLeaf(leaf);
    // The list is virtualized, so wait for the pane's file count and at least one rendered row.
    while (document.querySelector('.bl .bl-vlist-wrap')?.getAttribute('data-files') !== '500' || !document.querySelector('.bl .bl-file')) {
      await new Promise((r) => requestAnimationFrame(r));
    }
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    return performance.now() - t;
  }, { hub: HUB, notePath: notes[40] });
  row('backlinks pane on tab switch (500 links)', bl);

  // Tag pane with thousands of tags.
  const tags = await page.evaluate(async () => {
    const app = (window as any).__tessera;
    const t = performance.now();
    app.workspace.revealPane('tags');
    while (!document.querySelector('.tg-row')) await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    return { ms: performance.now() - t, n: app.metadata.tagCounts().size };
  });
  row('tag pane open', tags.ms, `${tags.n} tags`);

  // Graph view.
  const graph = await page.evaluate(async () => {
    const app = (window as any).__tessera;
    const t = performance.now();
    app.commands.execute('graph:open');
    while (!/nodes/.test(document.querySelector('.gr-status')?.textContent ?? '')) await new Promise((r) => requestAnimationFrame(r));
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    return performance.now() - t;
  });
  row('graph open', graph);
  await page.evaluate(() => {
    const app = (window as any).__tessera;
    for (const l of app.workspace.leaves()) if (l.viewState().type === 'graph') l.close();
  });

  // Renaming a note with 500 backlinks rewrites every linking note.
  const rename = await page.evaluate(async (hub) => {
    const app = (window as any).__tessera;
    const t = performance.now();
    await app.files.rename(hub, 'Hub renamed.md');
    const ms = performance.now() - t;
    await app.metadata.idle();
    return { ms, settled: performance.now() - t, back: app.metadata.backlinks('Hub renamed.md').length };
  }, HUB);
  expect(rename.back).toBe(HUB_LINKS);
  row('rename note with 500 backlinks', rename.ms, `index settled ${rename.settled.toFixed(0)}`);

  // Open and close 200 tabs; listeners and heap must return to where they were.
  const listeners = () =>
    page.evaluate(() => {
      const app = (window as any).__tessera;
      const count = (e: any) => [...(e.handlers?.values() ?? [])].reduce((n: number, s: Set<unknown>) => n + s.size, 0);
      return { vault: count(app.vault), metadata: count(app.metadata) };
    });
  const domListeners = async () => {
    let n = 0;
    for (const expr of ['window', 'document']) {
      const { result } = await cdp.send('Runtime.evaluate', { expression: expr });
      const { listeners } = await cdp.send('DOMDebugger.getEventListeners', { objectId: result.objectId! });
      n += listeners.length;
    }
    return n;
  };
  await page.evaluate(() => {
    const app = (window as any).__tessera;
    for (const l of [...app.workspace.leaves()].slice(1)) l.close();
  });
  await page.waitForTimeout(300);
  const before = { heap: await heapMB(cdp), em: await listeners(), dom: await domListeners() };
  await page.evaluate(async (paths) => {
    const app = (window as any).__tessera;
    for (const p of paths) {
      await app.workspace.openFile(p, { target: 'tab' });
      await new Promise((r) => requestAnimationFrame(r));
    }
    await new Promise((r) => setTimeout(r, 300));
    for (const l of [...app.workspace.leaves()].slice(1)) l.close();
    await new Promise((r) => setTimeout(r, 300));
  }, notes.slice(100, 300));
  const after = { heap: await heapMB(cdp), em: await listeners(), dom: await domListeners() };
  row('heap delta after 200 tabs opened and closed (MB)', after.heap - before.heap, `${before.heap.toFixed(1)} -> ${after.heap.toFixed(1)}`);
  row('listener delta (vault/metadata/dom)', after.em.vault - before.em.vault + after.em.metadata - before.em.metadata + after.dom - before.dom,
    `vault ${before.em.vault}->${after.em.vault}, metadata ${before.em.metadata}->${after.em.metadata}, dom ${before.dom}->${after.dom}`);

  const lines = rows.map(([name, ms, note]) => {
    const b = BUDGET[name] === undefined ? undefined : budgetMs(BUDGET[name]);
    const flag = b === undefined ? '' : ms <= b ? 'ok' : `OVER ${b}`;
    return `| ${name.padEnd(48)} | ${ms.toFixed(1).padStart(9)} | ${flag.padEnd(9)} | ${note ?? ''}`;
  });
  console.log(['| metric                                           |        ms | budget    | note', ...lines].join('\n'));
  await info.attach('perf-table', { body: lines.join('\n'), contentType: 'text/plain' });
  expect(after.em.vault - before.em.vault).toBeLessThanOrEqual(0);
  expect(after.em.metadata - before.em.metadata).toBeLessThanOrEqual(0);
});
