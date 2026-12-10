import { budgetMs } from '../timingBudget';
import { test, expect } from '@playwright/test';
import { bundleGraphFixture, ORIGIN, routeGraphFixture, type FixtureBundle } from '../../src/features/graph/fixture/bundle';

// Trace screenshots add canvas capture work to the frame measurements.
test.use({ trace: 'off' });

let bundle: FixtureBundle;
test.beforeAll(async () => { bundle = await bundleGraphFixture(process.env.GRAPH_PRESETS_BASELINE_ROOT ?? process.cwd()); });

test('trackpad zoom at 10000 nodes', async ({ page }) => {
  test.setTimeout(120_000);
  await page.context().route(/^https?:\/\/(?!localhost:4173\/)/, (route) => route.abort());
  await routeGraphFixture(page.context(), bundle);
  await page.goto(ORIGIN);
  await page.evaluate(() => (window as any).__graphFixture.mount({ kind: 'random', n: 10_000, edges: 30_000, settings: true }));
  await expect(page.locator('#main .gr-status')).toContainText('nodes', { timeout: 60_000 });
  await page.waitForFunction(() => (document.querySelector('#main .gr-view') as any).__graph.getStats().settled, null, { timeout: 60_000 });
  const result = await page.evaluate(async () => {
    const g = (document.querySelector('#main .gr-view') as any).__graph;
    const canvas = document.querySelector('#main .gr-labels')!;
    const rect = canvas.getBoundingClientRect();
    const samples: number[] = [];
    const frames: number[] = [];
    const pins = g.captureLayout().pins;
    g.getStats(true);
    let last = performance.now();
    for (let i = 0; i < 120; i++) {
      await new Promise<void>((resolve) => requestAnimationFrame((now) => { frames.push(now - last); last = now; resolve(); }));
      const start = performance.now();
      canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey: i % 2 === 0, deltaY: i % 4 < 2 ? -2 : 2, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2, cancelable: true }));
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    frames.shift();
    frames.sort((a, b) => a - b);
    return { handlerP95Ms: samples[Math.floor(samples.length * .95)], frameP95Ms: frames[Math.floor(frames.length * .95)], meanRenderMs: g.getStats().meanFrameMs, reusedPins: g.captureLayout().pins === pins };
  });
  console.log('graph trackpad 10000', JSON.stringify(result));
  expect(result.reusedPins).toBe(true);
  expect(result.handlerP95Ms).toBeLessThan(budgetMs(4));
  expect(result.meanRenderMs).toBeLessThan(budgetMs(12));
});

for (const includeLayout of [false, true]) for (const n of [10_000, 25_000]) {
  test(`preset switching at ${n} nodes${includeLayout ? ' with saved pins' : ''}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.context().route(/^https?:\/\/(?!localhost:4173\/)/, (route) => route.abort());
    await routeGraphFixture(page.context(), bundle);
    await page.goto(ORIGIN);
    await page.evaluate((n) => (window as any).__graphFixture.mount({ kind: 'clustered', n, settings: true }), n);
    await expect(page.locator('#main .gr-status')).toContainText('nodes', { timeout: 60_000 });
    await page.waitForTimeout(3_000);
    const result = await page.evaluate(async ({ baseline, includeLayout }) => {
      const w = window as any;
      const s = w.__env.hub.current();
      const g = (document.querySelector('#main .gr-view') as any).__graph;
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      if (includeLayout) {
        g.layout.send({ type: 'pause', paused: true });
        await wait(250);
        // Fixed clusters keep the pinned comparison independent of warmup tick counts.
        const folders = [...new Set<string>(g.model.ids.map((id: string) => id.split('/')[0]))].sort();
        g.model.ids.forEach((id: string, i: number) => {
          const cluster = folders.indexOf(id.split('/')[0]);
          const a = cluster / folders.length * Math.PI * 2;
          const r = 300 * Math.sqrt((i % 997) / 997);
          g.positions[i * 2] = Math.cos(a) * 900 + Math.cos(i * 2.399963) * r;
          g.positions[i * 2 + 1] = Math.sin(a) * 900 + Math.sin(i * 2.399963) * r;
        });
        g.flags.fill(8);
        s.set('showTags', true);
        await wait(650);
        s.set('showTags', false);
        await wait(650);
        g.autoFit = false;
        g.layout.send({ type: 'pause', paused: false });
      }
      const savedLayout = includeLayout && !baseline ? {
        camera: g.captureLayout().camera,
        pins: g.model.ids.map((id: string, i: number) => ({ id, x: g.positions[i * 2], y: g.positions[i * 2 + 1] })),
      } : undefined;
      const gaps: number[] = [];
      let active = true;
      let last = performance.now();
      const frame = (t: number) => { gaps.push(t - last); last = t; if (active) requestAnimationFrame(frame); };
      let displayKeptModel = true;
      if (!baseline) {
        const before = g.model;
        const p = w.__env.hub.presets.find('builtin:notes', 'global');
        s.preset.apply({ ...p, options: { ...p.options, showArrows: true } });
        await wait(100);
        displayKeptModel = g.model === before;
        s.preset.apply(p);
      }
      g.getStats(true);
      requestAnimationFrame(frame);
      const applies: number[] = [];
      for (let i = 0; i < 8; i++) {
        const start = performance.now();
        if (baseline) s.set('showTags', i % 2 === 0);
        else {
          const store = w.__env.hub.presets;
          const preset = store.find(i % 2 === 0 ? 'builtin:tags' : 'builtin:notes', 'global');
          s.preset.apply(includeLayout ? { ...preset, includeLayout, layout: savedLayout } : preset);
        }
        applies.push(performance.now() - start);
        await wait(650);
      }
      active = false;
      gaps.shift();
      gaps.sort((a, b) => a - b);
      const stats = g.getStats();
      return { displayKeptModel, p50Ms: gaps[Math.floor(gaps.length * .5)], p95Ms: gaps[Math.floor(gaps.length * .95)], maxGapMs: gaps.at(-1), meanFrameMs: stats.meanFrameMs, maxRenderMs: stats.maxRenderMs, maxApplyMs: Math.max(...applies), frames: gaps.length, renderFrames: stats.frames, zoom: stats.zoom, origin: stats.layoutOrigin, renderer: stats.renderer };
    }, { baseline: process.env.GRAPH_PRESETS_BASELINE === '1', includeLayout });
    console.log(`graph preset ${n}${includeLayout ? ' with saved pins' : ''} ${process.env.GRAPH_PRESETS_BASELINE ? 'before' : 'after'}`, JSON.stringify(result));
    expect(result.origin).toBe('partial');
    expect(result.displayKeptModel).toBe(true);
    expect(result.frames).toBeGreaterThan(8);
    expect(result.maxApplyMs).toBeLessThan(budgetMs(16.7));
  });
}
