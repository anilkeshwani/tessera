import { expect, test } from './harness';
import { boot } from './skin_acceptance_support';
import { writePdf } from './pdf_support';

// Measurement run, not a regression gate: PDF_PERF=1 prints the numbers docs/PDF.md reports.
test.skip(!process.env.PDF_PERF, 'set PDF_PERF=1 to measure');
test.setTimeout(240_000);

for (const pages of [10, 300, 1000]) {
  test(`measures a ${pages}-page PDF`, async ({ app: page }) => {
    await boot(page, 'light');
    const path = `Fieldwork/Perf ${pages}.pdf`;
    await writePdf(page, path, { pages, figures: [0, 1, 2] });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Performance.enable');
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      const { metrics } = await cdp.send('Performance.getMetrics');
      return metrics.find((m) => m.name === 'JSHeapUsedSize')!.value;
    };
    const heapBefore = await heap();
    const ttfp = await page.evaluate(async (p) => {
      const t0 = performance.now();
      await window.__tessera!.workspace.openFile(p);
      while (!document.querySelector('.pdf-page.is-drawn')) await new Promise((r) => requestAnimationFrame(r));
      return performance.now() - t0;
    }, path);
    await expect(page.locator('.pdf-page .textLayer span').first()).toBeAttached();
    // Scroll through the document at a steady 2,400 px per second and record every frame.
    const scroll = await page.evaluate(async () => {
      const el = document.querySelector<HTMLElement>('.pdf-scroll')!;
      const frames: number[] = [];
      const gaps: string[] = [];
      let last = performance.now();
      const start = last;
      const end = last + 6000;
      while (performance.now() < end) {
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        frames.push(now - last);
        if (now - last > 100) gaps.push(`${Math.round(now - last)}ms at ${Math.round(now - start)}ms, scrollTop ${Math.round(el.scrollTop)}`);
        el.scrollTop += ((now - last) / 1000) * 2400;
        last = now;
      }
      frames.sort((a, b) => a - b);
      const q = (p: number) => Math.round(frames[Math.min(frames.length - 1, Math.floor(p * frames.length))] * 10) / 10;
      const canvases = [...document.querySelectorAll<HTMLCanvasElement>('.pdf-page canvas')];
      return {
        frames: frames.length,
        p50: q(0.5),
        p95: q(0.95),
        max: q(1),
        over50: frames.filter((f) => f > 50).length,
        canvases: canvases.length,
        canvasMpx: Math.round(canvases.reduce((s, c) => s + c.width * c.height, 0) / 1e5) / 10,
        pageNodes: document.querySelectorAll('.pdf-page').length,
        gaps,
      };
    });
    const heapAfter = await heap();
    const result = { pages, ttfpMs: Math.round(ttfp), ...scroll, heapMB: Math.round((heapAfter - heapBefore) / 1e5) / 10 };
    console.log(`PDF_PERF ${JSON.stringify(result)}`);
    expect(ttfp).toBeGreaterThan(0);
  });
}

test('measures search extraction of a 300-page PDF', async ({ app: page }) => {
  await boot(page, 'light');
  await writePdf(page, 'Fieldwork/Perf extract.pdf', { pages: 300 });
  // The command exists only after the reader loads; open the file first.
  await page.evaluate(() => window.__tessera!.workspace.openFile('Fieldwork/Perf extract.pdf'));
  await expect(page.locator('.pdf-page.is-drawn').first()).toBeVisible({ timeout: 20_000 });
  const elapsed = await page.evaluate(async () => {
    const app = window.__tessera!;
    const t0 = performance.now();
    await app.commands.execute('pdf:toggle-vault-search');
    for (;;) {
      const hits = await app.search.search('"page 80 marker"');
      if (hits.some((h) => h.path === 'Fieldwork/Perf extract.pdf')) break;
      await new Promise((r) => setTimeout(r, 100));
      if (performance.now() - t0 > 120_000) throw new Error('extraction did not finish');
    }
    return performance.now() - t0;
  });
  console.log(`PDF_PERF ${JSON.stringify({ extractFirst80of300PagesMs: Math.round(elapsed) })}`);
});
