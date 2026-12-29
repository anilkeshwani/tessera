import { test, expect, type Page } from '@playwright/test';
import { bundleGraphFixture, ORIGIN, routeGraphFixture, type FixtureBundle } from '../../src/features/graph/fixture/bundle';

// Frame cost of the 25,000-node graph with round, square and ring nodes, on both renderers. Prints the
// numbers for the skins hand-back; asserts only that squares and rings cost no more than circles plus noise.
let bundle: FixtureBundle;

test.beforeAll(async () => {
  bundle = await bundleGraphFixture(process.cwd());
});

// Draws frames of the paused layout from the page and reads their main-thread cost. Playwright mouse
// input waits for drawn frames, and software GL draws a 25,000-node frame in a second or more, so
// frames are requested directly and each sample stops at 30 frames or 4 s.
async function sample(page: Page) {
  return page.evaluate(async () => {
    const g = (document.querySelector('#main .gr-view') as any).__graph;
    const frame = () => new Promise<void>((resolve) => { g.request(); requestAnimationFrame(() => resolve()); });
    // The first frame after a shape change rebuilds colors and flags; it is not the steady cost.
    await frame();
    g.getStats(true);
    const started = performance.now();
    for (let i = 0; i < 30 && (i < 3 || performance.now() - started < 4_000); i++) await frame();
    const s = g.getStats();
    return { frames: s.frames, wallMs: +(performance.now() - started).toFixed(1), meanFrameMs: +s.meanFrameMs.toFixed(3), maxFrameMs: +s.maxFrameMs.toFixed(2), maxRenderMs: +s.maxRenderMs.toFixed(2), renderer: s.renderer };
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
    test.setTimeout(240_000);
    await routeGraphFixture(page.context(), bundle);
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => '__graphFixture' in window);
    await page.evaluate((renderer) => (window as any).__graphFixture.mount({ kind: 'clustered', n: 25_000, renderer }), renderer);
    await expect(page.locator('#main .gr-status')).toContainText(/nodes/, { timeout: 60_000 });
    // The layout keeps moving for minutes at this size. It is paused so that every shape draws the
    // same positions and no layout work lands in one shape's frames.
    await page.waitForTimeout(3_000);
    await page.evaluate(() => (document.querySelector('#main .gr-view') as any).__graph.layout.send({ type: 'pause', paused: true }));
    const out: Record<string, number[]> = { circle: [], square: [], ring: [] };
    // Several rounds in rotating order, so no shape always runs first.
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
    // A shared runner's best of three still varies by a few percent more than a laptop's median.
    const limit = pick(out.circle) * (process.env.CI ? 1.4 : 1.25) + 0.5;
    expect(pick(out.square)).toBeLessThan(limit);
    expect(pick(out.ring)).toBeLessThan(limit);
  });
}
