import { test, expect, type Page } from '@playwright/test';
import { bundleGraphFixture, ORIGIN, routeGraphFixture, type FixtureBundle } from '../../src/features/graph/fixture/bundle';
import { budgetMs } from '../timingBudget';

let bundle: FixtureBundle;
const SHOTS = process.env.GRAPH_SHOTS_DIR;
const renderer = process.env.GRAPH_RENDERER;

test.beforeAll(async () => {
  bundle = await bundleGraphFixture(process.cwd());
});

/** Pans and zooms for ~2 s while sampling requestAnimationFrame intervals in the page. */
async function interact(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.__frames = [];
    let last = performance.now();
    const loop = (t: number) => {
      w.__frames.push(t - last);
      last = t;
      if (w.__sampling) requestAnimationFrame(loop);
    };
    w.__sampling = true;
    requestAnimationFrame(loop);
    (document.querySelector('#main .gr-view') as any).__graph.getStats(true);
  });
  // Pans alternate direction so the graph stays in view the whole time.
  for (let k = 0; k < 4; k++) {
    const [a, b] = k % 2 ? [[550, 450], [350, 300]] : [[350, 300], [550, 450]];
    await page.mouse.move(a[0], a[1]);
    await page.mouse.down();
    await page.mouse.move(b[0], b[1], { steps: 30 });
    await page.mouse.up();
    await page.mouse.move(500, 400);
    for (let i = 0; i < 6; i++) await page.mouse.wheel(0, k % 2 ? 60 : -60);
  }
  return page.evaluate(() => {
    const w = window as any;
    w.__sampling = false;
    const f = (w.__frames as number[]).slice(2).sort((a, b) => a - b);
    const pct = (p: number) => f[Math.min(f.length - 1, Math.floor(f.length * p))];
    return { samples: f.length, medianMs: pct(0.5), p95Ms: pct(0.95), stats: (document.querySelector('#main .gr-view') as any).__graph.getStats() };
  });
}

test('10,000 nodes and 30,000 links stay interactive', async ({ context }) => {
  // On CI runners the first pass of pans and zooms on the phone project took up to 100 s while the layout ran.
  test.setTimeout(240_000);
  await routeGraphFixture(context, bundle);
  const page = await context.newPage();
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => '__graphFixture' in window);
  const t0 = Date.now();
  await page.evaluate((renderer) => (window as any).__graphFixture.mount({ kind: 'random', n: 10_000, edges: 30_000, renderer }), renderer);
  // Orphans are hidden by default, so a few of the random graph's 10,000 nodes drop out.
  await expect(page.locator('#main .gr-status')).toContainText(/\b9,9\d\d nodes · 30,000 links|10,000 nodes/);
  console.log(`mounted and first model in ${Date.now() - t0} ms`);

  const during = await interact(page);
  console.log('while layout runs', JSON.stringify(during));
  await page.waitForFunction(() => (document.querySelector('#main .gr-view') as any).__graph.getStats().settled, null, { timeout: 60_000 });
  console.log(`layout settled ${Date.now() - t0} ms after mount`);
  const after = await interact(page);
  console.log('after settle', JSON.stringify(after));
  await page.evaluate(() => (document.querySelector('#main .gr-view') as any).__graph.fit(false));
  await page.waitForTimeout(100);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-10k-${after.stats.renderer}.png` });

  expect(after.stats.layoutInWorker).toBe(true);
  // Main-thread cost per frame must leave room for 60 fps; wall-clock fps depends on the GPU.
  expect(after.stats.meanFrameMs).toBeLessThan(budgetMs(12));
});
