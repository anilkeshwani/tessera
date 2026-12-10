import { test, expect, type Page } from '@playwright/test';
import { bundleGraphFixture, ORIGIN, routeGraphFixture, type FixtureBundle } from '../../src/features/graph/fixture/bundle';

// Frame cost of the 25,000-node graph with round, square and ring nodes, on both renderers. Prints the
// numbers for the skins hand-back; asserts only that squares and rings cost no more than circles plus noise.
let bundle: FixtureBundle;

test.beforeAll(async () => {
  bundle = await bundleGraphFixture(process.cwd());
});

async function sample(page: Page) {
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
  for (let k = 0; k < 1; k++) {
    const [a, b] = k % 2 ? [[550, 450], [350, 300]] : [[350, 300], [550, 450]];
    await page.mouse.move(a[0], a[1]);
    await page.mouse.down();
    await page.mouse.move(b[0], b[1], { steps: 3 });
    await page.mouse.up();
    await page.mouse.move(500, 400);
    for (let i = 0; i < 1; i++) await page.mouse.wheel(0, k % 2 ? 60 : -60);
  }
  return page.evaluate(() => {
    const w = window as any;
    w.__sampling = false;
    const f = (w.__frames as number[]).slice(2).sort((a, b) => a - b);
    const pct = (p: number) => f[Math.min(f.length - 1, Math.floor(f.length * p))];
    const s = (document.querySelector('#main .gr-view') as any).__graph.getStats();
    return { fps: +(1000 / pct(0.5)).toFixed(1), medianMs: +pct(0.5).toFixed(2), p95Ms: +pct(0.95).toFixed(2), meanFrameMs: +s.meanFrameMs.toFixed(3), maxRenderMs: +s.maxRenderMs.toFixed(2), renderer: s.renderer };
  });
}

async function setShape(page: Page, shape: 'circle' | 'square' | 'ring') {
  await page.evaluate((shape) => {
    if (shape !== 'circle') document.documentElement.dataset.layoutGraphNodes = shape;
    else delete document.documentElement.dataset.layoutGraphNodes;
    window.dispatchEvent(new CustomEvent('tessera:layout-change', { detail: ['graphNodes'] }));
  }, shape);
}

for (const renderer of ['webgl', 'canvas'] as const) {
  test(`25,000 nodes: squares and rings cost no more than circles (${renderer})`, async ({ page }) => {
    test.setTimeout(160_000);
    await routeGraphFixture(page.context(), bundle);
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => '__graphFixture' in window);
    await page.evaluate((renderer) => (window as any).__graphFixture.mount({ kind: 'clustered', n: 25_000, renderer }), renderer);
    await expect(page.locator('#main .gr-status')).toContainText(/nodes/, { timeout: 60_000 });
    // The layout keeps moving for minutes at this size; frame cost is measured on the same graph
    // for both shapes, alternating, so the layout's own work affects both alike.
    await page.waitForTimeout(3_000);
    const out: Record<string, number[]> = { circle: [], square: [], ring: [] };
    // Several rounds in rotating order, so no shape always runs first while the layout is busiest.
    const order = ['circle', 'square', 'ring'] as const;
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < order.length; i++) {
        const shape = order[(i + round) % order.length];
        await setShape(page, shape);
        const r = await sample(page);
        out[shape].push(r.meanFrameMs);
        console.log(`graph 25k ${renderer} ${shape} round ${round}`, JSON.stringify(r));
      }
    }
    // Load from other workers only adds time, so CI compares best runs; local runs compare medians.
    const pick = (xs: number[]) => (process.env.CI ? Math.min(...xs) : [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]);
    expect(pick(out.square)).toBeLessThan(pick(out.circle) * 1.25 + 0.5);
    expect(pick(out.ring)).toBeLessThan(pick(out.circle) * 1.25 + 0.5);
  });
}
