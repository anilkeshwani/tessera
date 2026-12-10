// Shared interaction benchmark for a draw.io engine inside an iframe. Runs from Playwright with
// the page and the engine's frame; the same steps run against Tessera and against stock draw.io.
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ElementHandle, Frame, Page } from '@playwright/test';


export async function measure(page: Page, frame: Frame, iframeHandle: ElementHandle, scale: number): Promise<Record<string, unknown>> {
  const box = (await iframeHandle.boundingBox())!;
  // Frame timing: count frames and the longest gap while an interaction runs.
  const startTiming = () => frame.evaluate(() => {
    const w = window as any;
    const t = (w.__perf = { frames: 0, worst: 0, last: performance.now(), on: true });
    const tick = (now: number) => { if (!t.on) return; t.frames++; t.worst = Math.max(t.worst, now - t.last); t.last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  const stopTiming = () => frame.evaluate(() => { const t = (window as any).__perf; t.on = false; return { frames: t.frames, worstFrameMs: Math.round(t.worst) }; });
  // Neither app exposes its graph. Every graph event goes through mxEventSource.fireEvent, and the
  // main graph is the one drawing into the diagram container; a zoom step makes it fire.
  await frame.evaluate(() => {
    const w = (window as any);
    const o = w.mxEventSource.prototype.fireEvent;
    w.mxEventSource.prototype.fireEvent = function (this: any, ...a: unknown[]) {
      if (!w.__graph && this instanceof w.mxGraph && this.container?.classList?.contains('geDiagramContainer')) w.__graph = this;
      return o.apply(this, a);
    };
  });
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  // One zoom step in and out makes the main view validate; a plain scroll does not.
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.mouse.wheel(0, 120);
  await page.keyboard.up('Control');
  await frame.waitForFunction(() => !!((window as any)).__graph, null, { timeout: 10000 });
  // The wheel zoom lands after a delay; setting the scale before it does would be undone by it.
  await frame.waitForFunction(() => (window as any).__graph.cumulativeZoomFactor === 1, null, { timeout: 10000 });
  // Both apps fit the file to their own canvas size; one fixed scale makes them draw alike.
  await frame.evaluate((s) => { (window as any).__graph.zoomTo(s); }, scale);
  await frame.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(r), 300)));
  const settled = await frame.evaluate(() => (window as any).__graph.view.scale);
  if (Math.abs(settled - scale) > 1e-9) throw new Error(`the view moved to scale ${settled} after the benchmark set ${scale}`);
  // Select the first 200 vertices and find a point on one of them, in page coordinates.
  const target = await frame.evaluate(() => {
    const g = (window as any).__graph;
    const cells = Object.values(g.model.cells as Record<string, any>).filter((c: any) => g.model.isVertex(c) && c.parent && c.parent.parent === g.model.root).slice(0, 200);
    g.setSelectionCells(cells);
    g.scrollCellToVisible(cells[0], true);
    const s = g.view.getState(cells[0]);
    const r = g.container.getBoundingClientRect();
    return { cx: s.getCenterX(), cy: s.getCenterY(), sl: g.container.scrollLeft, st: g.container.scrollTop, rl: r.left, rt: r.top, n: cells.length };
  });
  const px = box.x + target.rl + target.cx - target.sl;
  const py = box.y + target.rt + target.cy - target.st;
  const out: Record<string, unknown> = { selected: target.n };
  // How much each app draws: scale and the number of shapes inside the visible area.
  out.view = await frame.evaluate(() => {
    const g = (window as any).__graph;
    const c = g.container;
    const vis = { x: c.scrollLeft, y: c.scrollTop, w: c.clientWidth, h: c.clientHeight };
    let onScreen = 0;
    for (const s of Object.values(g.view.states.map as any ?? {})) {
      const st: any = s;
      if (st.cell && g.model.isVertex(st.cell) && st.x + st.width > vis.x && st.x < vis.x + vis.w && st.y + st.height > vis.y && st.y < vis.y + vis.h) onScreen++;
    }
    return { scale: g.view.scale, gridSize: g.gridSize, onScreen, w: vis.w, h: vis.h };
  });

  // Drag: 30 pointer moves, then release; timed until the next frame paints.
  await startTiming();
  let t0 = Date.now();
  await page.mouse.move(px, py);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(px + i * 4, py + i * 3);
  await page.mouse.up();
  await frame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  out.drag200 = { ms: Date.now() - t0, ...(await stopTiming()) };
  out.dragMoved = await frame.evaluate(() => { const g = (window as any).__graph; const c = g.getSelectionCells()[0]; return c ? g.model.getGeometry(c).x : null; });

  // Pan: 20 wheel steps. Zoom: 10 ctrl+wheel steps.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await startTiming();
  t0 = Date.now();
  for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 120);
  await frame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  out.pan20 = { ms: Date.now() - t0, ...(await stopTiming()) };
  await startTiming();
  t0 = Date.now();
  await page.keyboard.down('Control');
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await frame.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 50)));
  out.zoom10 = { ms: Date.now() - t0, ...(await stopTiming()) };

  // Memory: JS heap of the whole page (app or host page plus the frame), after a GC.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('Performance.enable');
  const { metrics } = await cdp.send('Performance.getMetrics');
  const m = Object.fromEntries(metrics.map((x: { name: string; value: number }) => [x.name, x.value]));
  out.heapMB = +(m.JSHeapUsedSize / 1e6).toFixed(1);
  out.nodes = m.Nodes;
  return out;
}

export function synthetic(n: number): string {
  const styles = ['rounded=1;whiteSpace=wrap;html=1;fillColor=#dae8fc;strokeColor=#6c8ebf;', 'ellipse;whiteSpace=wrap;html=1;fillColor=#d5e8d4;strokeColor=#82b366;', 'rhombus;whiteSpace=wrap;html=1;fillColor=#fff2cc;strokeColor=#d6b656;', 'shape=cylinder3;whiteSpace=wrap;html=1;boundedLbl=1;size=8;'];
  const cols = Math.ceil(Math.sqrt(n));
  let cells = '<mxCell id="0"/><mxCell id="1" parent="0"/>';
  for (let i = 0; i < n; i++) {
    const x = (i % cols) * 160, y = Math.floor(i / cols) * 100;
    cells += `<mxCell id="v${i}" value="Node ${i}" style="${styles[i % styles.length]}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="120" height="60" as="geometry"/></mxCell>`;
  }
  for (let i = 0; i < n; i++) {
    const t = i % cols === cols - 1 ? i + cols : i + 1;
    if (t >= n) continue;
    cells += `<mxCell id="e${i}" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;" edge="1" parent="1" source="v${i}" target="v${t}"><mxGeometry relative="1" as="geometry"/></mxCell>`;
  }
  return `<mxfile host="Tessera"><diagram id="p1" name="Page-1"><mxGraphModel dx="1000" dy="1000" grid="1" gridSize="10" guides="1" page="1" pageWidth="850" pageHeight="1100"><root>${cells}</root></mxGraphModel></diagram></mxfile>`;
}
