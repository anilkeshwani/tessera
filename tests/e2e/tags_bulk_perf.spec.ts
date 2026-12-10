import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { budgetMs } from '../timingBudget';
import { expect, ORIGIN, test } from './harness';

// A tag rename across the synthetic 10,000-note vault: the preview and the apply run in time
// slices, so the main thread never blocks long enough to drop keystrokes. Run outside the
// command sandbox (single-process Chromium distorts the timings).

const NOTES = 10_000;
const VAULT_ID = 'bulk-perf-vault';
const VAULT_NAME = 'Bulk perf vault';
const LIB = readFileSync(join(process.cwd(), 'scripts/synthetic_vault_lib.mjs'), 'utf8').replace(/^export /gm, '');

const SEED_WORKER = `
${LIB}
onmessage = async (ev) => {
  const { id, count } = ev.data;
  const files = generateVault(count, 7);
  // Every note gets the tag inline too, so the rename touches all 10,000 notes.
  for (const f of files) f.text += '\\nFiled under #bulkperf and #bulkperf/sub.\\n';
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

test('renaming a tag in 10,000 notes keeps the main thread responsive', async ({ app: page }, info) => {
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
    { src: SEED_WORKER, args: { id: VAULT_ID, count: NOTES } },
  );
  await page.evaluate(([id, name]) => localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id, name, lastOpened: 0 }], lastOpenedId: id })), [VAULT_ID, VAULT_NAME]);
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root', { timeout: 60_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  });
  expect(await page.evaluate(() => window.__tessera!.metadata.filesWithTag('bulkperf').length)).toBe(NOTES);

  // Open one note and keep a probe running: the longest gap between 10 ms timer ticks, and how long
  // each synthetic keystroke waits before its handler runs.
  const first = await page.evaluate(() => window.__tessera!.metadata.filesWithTag('bulkperf').sort()[0]);
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p, { state: { mode: 'source' } }), first);
  await page.locator('.cm-content').first().click();
  await page.evaluate(() => {
    const w = window as any;
    const probe = (w.__probe = { maxGap: 0, last: performance.now(), keyDelays: [] as number[], timer: 0 as any, long: [] as number[] });
    probe.timer = setInterval(() => {
      const now = performance.now();
      probe.maxGap = Math.max(probe.maxGap, now - probe.last - 10);
      probe.last = now;
    }, 10);
    document.addEventListener('keydown', (e) => probe.keyDelays.push(performance.now() - e.timeStamp), true);
    try {
      new PerformanceObserver((l) => l.getEntries().forEach((e) => probe.long.push(e.duration))).observe({ type: 'longtask' });
    } catch {}
  });

  const t0 = Date.now();
  await page.evaluate(() => window.__tessera!.workspace.revealPane('tags'));
  const row = page.locator('.tg-row', { has: page.locator('.tg-name', { hasText: /^#bulkperf$/ }) }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click({ button: 'right' });
  await page.locator('.menu-item', { hasText: 'Rename...' }).click();
  await page.locator('.dialog-input').fill('renamedperf');
  await page.locator('.dialog-input').press('Enter');
  await expect(page.locator('[data-testid=bulk-summary]')).toHaveText(`${NOTES.toLocaleString('en-US')} notes and ${(NOTES * 2).toLocaleString('en-US')} tags will change.`, { timeout: 300_000 });
  const scanMs = Date.now() - t0;
  const scanProbe = await page.evaluate(() => {
    const p = (window as any).__probe;
    const out = { maxGap: p.maxGap, longest: Math.max(0, ...p.long) };
    p.maxGap = 0;
    p.long = [];
    return out;
  });

  const t1 = Date.now();
  await page.locator('[data-testid=bulk-apply]').click();
  // Type while the apply runs; each key must reach the editor without a long wait.
  const typed: number[] = [];
  for (let i = 0; i < 20; i++) {
    const s = Date.now();
    await page.keyboard.type('x');
    typed.push(Date.now() - s);
    await page.waitForTimeout(150);
  }
  await expect(page.locator('[data-testid=bulk-undo-toast]')).toBeVisible({ timeout: 600_000 });
  const applyMs = Date.now() - t1;
  const applyProbe = await page.evaluate(() => {
    const p = (window as any).__probe;
    clearInterval(p.timer);
    return { maxGap: p.maxGap, longest: Math.max(0, ...p.long), keyDelay: Math.max(0, ...p.keyDelays) };
  });
  const sample = await page.evaluate(async (p) => window.__tessera!.vault.read(p), first);
  console.log(`bulk rename on ${NOTES} notes: scan ${scanMs} ms (max gap ${scanProbe.maxGap.toFixed(0)} ms, longest task ${scanProbe.longest.toFixed(0)} ms); apply ${applyMs} ms (max gap ${applyProbe.maxGap.toFixed(0)} ms, longest task ${applyProbe.longest.toFixed(0)} ms); longest keydown wait ${applyProbe.keyDelay.toFixed(0)} ms`);
  expect(sample).toContain('#renamedperf/sub');
  // A frozen UI shows gaps of seconds; these ceilings catch any slice that runs long.
  expect(scanProbe.maxGap).toBeLessThan(budgetMs(200));
  expect(applyProbe.maxGap).toBeLessThan(budgetMs(200));
  expect(applyProbe.keyDelay).toBeLessThan(budgetMs(100));
  expect(typed.length).toBe(20);
});
