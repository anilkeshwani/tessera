import type { CDPSession, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { budgetMs } from '../timingBudget';
import { expect, ORIGIN, test } from './harness';

// Search latency on the synthetic 10,000-note vault: the first screen of results after a warm start,
// steady-state queries and the search worker's heap. Tagged @perf; run it outside the command sandbox
// (TESSERA_SANDBOX=1 runs workers on the page thread and invalidates the timings).

const NOTES = 10_000;
const VAULT_ID = 'search-timing-vault';
const VAULT_NAME = 'Search timing vault';
const RARE = 'zyzzyvaquux';
const WARM_RUNS = 5;
const STEADY_ROUNDS = 8;
const STEADY_QUERIES = ['lorem', RARE, 'dolor sit', '"dolor sit"', 'tag:#project', 'consequat', 'resume', 'cupidatat proident'];

const LIB = readFileSync(join(process.cwd(), 'scripts/synthetic_vault_lib.mjs'), 'utf8').replace(/^export /gm, '');

const SEED_WORKER = `
${LIB}
onmessage = async (ev) => {
  const { id, count, rare } = ev.data;
  const files = generateVault(count, 7);
  files[1234].text += '\\nA rare word: ' + rare + '.\\n';
  files[2345].text += '\\nMy résumé lists São Paulo and the Straße.\\n';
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
    const h = await (await dir.getFileHandle(f.path.slice(i + 1), { create: true })).createSyncAccessHandle();
    h.truncate(0);
    h.write(enc.encode(f.text), { at: 0 });
    h.flush();
    h.close();
  }
  postMessage({ written: files.length });
};
`;

function stats(xs: number[]): { median: number; p95: number; max: number; n: number } {
  const s = [...xs].sort((a, b) => a - b);
  return { median: s[s.length >> 1], p95: s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)], max: s[s.length - 1], n: s.length };
}

const fmt = (x: { median: number; p95: number; max: number; n: number }) => `median ${x.median.toFixed(1)} ms, p95 ${x.p95.toFixed(1)} ms, max ${x.max.toFixed(1)} ms, n ${x.n}`;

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

/** True once the search worker has written its index (builds without persistence never do). */
async function searchPersisted(page: Page): Promise<boolean> {
  return page.evaluate(
    (name) =>
      new Promise<boolean>((resolve) => {
        const req = indexedDB.open(`tessera-search:${name}`);
        req.onerror = () => resolve(false);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('index')) return resolve(false), db.close();
          const c = db.transaction('index').objectStore('index').count();
          c.onsuccess = () => (resolve(c.result > 0), db.close());
          c.onerror = () => (resolve(false), db.close());
        };
      }),
    VAULT_NAME,
  );
}

async function waitIndexReady(page: Page): Promise<void> {
  await page.waitForSelector('.ws-root', { timeout: 60_000 });
  await page.waitForFunction(() => performance.getEntriesByName('tessera:index-ready').length > 0, null, { timeout: 120_000, polling: 50 });
}

/** Heap of the search worker through the browser-level target API, after two garbage collections. */
async function workerHeapMB(cdp: CDPSession): Promise<number | null> {
  const { targetInfos } = await cdp.send('Target.getTargets');
  const t = targetInfos.find((x) => /search\.worker/.test(x.url));
  if (!t) return null;
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: false });
  let next = 1;
  const call = (method: string) =>
    new Promise<any>((resolve) => {
      const id = next++;
      const onMsg = (e: { sessionId: string; message: string }) => {
        const m = JSON.parse(e.message);
        if (e.sessionId === sessionId && m.id === id) {
          cdp.off('Target.receivedMessageFromTarget', onMsg);
          resolve(m.result);
        }
      };
      cdp.on('Target.receivedMessageFromTarget', onMsg);
      void cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method }) });
    });
  await call('HeapProfiler.collectGarbage');
  await call('HeapProfiler.collectGarbage');
  const r = await call('Runtime.getHeapUsage');
  await cdp.send('Target.detachFromTarget', { sessionId });
  return r.usedSize / 1048576;
}

test('search latency and worker heap on 10,000 notes @perf', { tag: '@perf' }, async ({ app: page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'desktop only');
  test.setTimeout(900_000);

  await page.route(`${ORIGIN}/__seed`, (r) => r.fulfill({ body: '<!doctype html><title>seed</title>', contentType: 'text/html' }));
  await page.goto(`${ORIGIN}/__seed`);
  await page.evaluate(
    ({ src, args }) =>
      new Promise((resolve, reject) => {
        const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
        w.onmessage = (e) => resolve(e.data);
        w.onerror = (e) => reject(new Error(e.message));
        w.postMessage(args);
      }),
    { src: SEED_WORKER, args: { id: VAULT_ID, count: NOTES, rare: RARE } },
  );
  await page.evaluate(
    ([id, name]) => localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id, name, lastOpened: 0 }], lastOpenedId: id })),
    [VAULT_ID, VAULT_NAME],
  );
  await page.goto(`${ORIGIN}/`);
  await waitIndexReady(page);
  await expect.poll(() => persistedCount(page), { timeout: 180_000, intervals: [500] }).toBeGreaterThanOrEqual(NOTES);
  // A warm start is one with the persisted caches written; builds that persist no search index go on after 10 s.
  const searchSaved = await expect
    .poll(() => searchPersisted(page), { timeout: 10_000, intervals: [250] })
    .toBe(true)
    .then(() => true, () => false);
  console.log(`search index persisted before the warm runs: ${searchSaved}`);

  // First screen after a warm start: the query runs 500 ms after the index is ready, from the
  // Enter key in the search pane (which skips the typing debounce) to the first painted result row.
  const firstScreen: number[] = [];
  const firstComplete: number[] = [];
  for (let run = 0; run < WARM_RUNS; run++) {
    await page.goto(`${ORIGIN}/`);
    await waitIndexReady(page);
    await page.evaluate(() => (window as any).__tessera.workspace.revealPane('search'));
    await page.waitForSelector('.sr-input-field');
    await page.waitForTimeout(500);
    const r = await page.evaluate(async () => {
      const input = document.querySelector<HTMLInputElement>('.sr-input-field')!;
      const s = (window as any).__tessera.search;
      let done = 0;
      const orig = s.search.bind(s);
      s.search = (q: string, o: unknown) => orig(q, o).then((x: unknown) => ((done = performance.now()), x));
      input.value = 'lorem';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const t0 = performance.now();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      while (!document.querySelector('.sr-file')) await new Promise((r) => setTimeout(r, 1));
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      const painted = performance.now() - t0;
      while (!done) await new Promise((r) => setTimeout(r, 5));
      s.search = orig;
      return { painted, complete: done - t0 };
    });
    firstScreen.push(r.painted);
    firstComplete.push(r.complete);
    const st = await page.evaluate(() => (window as any).__tessera.search.stats);
    const load = 'restored' in st ? `; ${st.restored} notes from the persisted index in ${st.restoreMs.toFixed(0)} ms, texts loaded in ${st.loadMs.toFixed(0)} ms` : '';
    console.log(`  warm run ${run + 1}: first row painted ${r.painted.toFixed(1)} ms, complete ${r.complete.toFixed(1)} ms${load}`);
  }

  // Steady state: the index is loaded; each query runs through the engine API.
  await page.evaluate(() => (window as any).__tessera.search.search('lorem'));
  const cdp = await context.newCDPSession(page);
  const heapBefore = await workerHeapMB(cdp);
  const total: number[] = [];
  const first: number[] = [];
  const perQuery: Record<string, number[]> = {};
  for (let round = 0; round < STEADY_ROUNDS; round++) {
    for (const q of STEADY_QUERIES) {
      const r = await page.evaluate(async (q) => {
        const s = (window as any).__tessera.search;
        let firstAt = 0;
        const t = performance.now();
        // Builds without streaming reject a function in the options, so it is passed only when supported.
        const opts = 'chunks' in s.stats ? { sort: 'relevance', onResults: () => (firstAt ||= performance.now()) } : { sort: 'relevance' };
        const res = await s.search(q, opts);
        const end = performance.now();
        return { ms: end - t, first: (firstAt || end) - t, n: res.length };
      }, q);
      total.push(r.ms);
      first.push(r.first);
      (perQuery[q] ??= []).push(r.ms);
    }
  }
  // Quick switcher: per keystroke, typed 300 ms after opening, as a person would.
  const switcher: { keys: number[] }[] = [];
  for (let run = 0; run < 3; run++) {
    switcher.push(
      await page.evaluate(async () => {
        const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        (window as any).__tessera.commands.execute('switcher:open');
        while (!document.querySelector('.suggest-item')) await new Promise((r) => requestAnimationFrame(r));
        await new Promise((r) => setTimeout(r, 300));
        const input = document.querySelector<HTMLInputElement>('.suggest-input')!;
        const keys: number[] = [];
        for (const c of 'lorem ips 12') {
          const k = performance.now();
          input.value += c;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          document.body.getBoundingClientRect();
          keys.push(performance.now() - k);
          await frame();
        }
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await frame();
        return { keys };
      }),
    );
  }
  const keys = switcher.flatMap((s) => s.keys);
  const heap = await workerHeapMB(cdp);

  console.log(`first screen after warm start: ${fmt(stats(firstScreen))}`);
  console.log(`first query complete after warm start: ${fmt(stats(firstComplete))}`);
  console.log(`steady-state first chunk: ${fmt(stats(first))}`);
  console.log(`steady-state complete: ${fmt(stats(total))}`);
  for (const [q, xs] of Object.entries(perQuery)) console.log(`  ${q}: ${fmt(stats(xs))}, first ${xs[0].toFixed(1)} ms`);
  console.log(`switcher keystroke: ${fmt(stats(keys))}`);
  const mb = (x: number | null) => (x === null ? 'not measured' : `${x.toFixed(1)} MB`);
  console.log(`search worker heap: ${mb(heapBefore)} before structured queries, ${mb(heap)} after`);

  if (process.env.SEARCH_TIMING_ENFORCE !== '0') {
    expect(stats(firstScreen).median).toBeLessThan(budgetMs(100));
    expect(stats(total).p95).toBeLessThan(budgetMs(30));
    expect(stats(keys).max).toBeLessThan(budgetMs(16));
  }
});
