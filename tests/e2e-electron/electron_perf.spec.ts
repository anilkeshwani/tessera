import { test } from '@playwright/test';
import { existsSync } from 'node:fs';
import { buildApp, generateVault, launch, shoot, tempDir, waitForWorkspace } from './electron_harness';

// Opt-in: TESSERA_ELECTRON_PERF=1 npm run test:electron -- -g perf. TESSERA_PERF_VAULT reuses an existing synthetic vault.
test.skip(process.env.TESSERA_ELECTRON_PERF !== '1', 'set TESSERA_ELECTRON_PERF=1 to run');

test('perf: 10,000-note synthetic vault', async () => {
  test.setTimeout(600_000);
  buildApp();
  let vault = process.env.TESSERA_PERF_VAULT ?? '';
  if (!vault || !existsSync(vault)) {
    vault = tempDir('perf-vault');
    const t = Date.now();
    generateVault(vault, 10_000);
    console.log(`generated 10000 notes in ${Date.now() - t} ms at ${vault}`);
  }
  for (const run of [1, 2]) {
    const t0 = Date.now();
    const { app, page, userData } = await launch({ vault });
    await waitForWorkspace(page);
    const tInteractive = Date.now() - t0;
    const tFiles = await page.evaluate(async () => {
      const id = (await window.tesseraNative!.vaults.list())[0].id;
      const t = performance.now();
      const all = await window.tesseraNative!.fs.listAll(id);
      return { ms: Math.round(performance.now() - t), count: all.length };
    });
    const tIndex = await page.evaluate(async () => {
      const t = performance.now();
      await window.__tessera!.metadata.ready;
      return Math.round(performance.now() - t);
    });
    const tIndexedAt = Date.now() - t0;
    const mem = await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => ({ type: m.type, mb: Math.round(m.memory.workingSetSize / 1024) })));
    const total = mem.reduce((s, m) => s + m.mb, 0);
    const heap = await page.evaluate(() => Math.round(((performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize) / 1048576));
    console.log(`PERF run ${run}: interactive ${tInteractive} ms; listAll ${tFiles.ms} ms (${tFiles.count} entries); wait for index ready after interactive +${tIndex} ms (total ${tIndexedAt} ms from launch); memory ${total} MB across processes ${JSON.stringify(mem)}; renderer JS heap ${heap} MB`);
    if (run === 2) await shoot(page, app, '06-perf-10k');
    await app.close();
    void userData;
  }
});
