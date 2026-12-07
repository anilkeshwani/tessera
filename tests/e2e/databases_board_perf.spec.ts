import type { CDPSession, Page } from '@playwright/test';
import { boot, openFile, seed } from './databases_helpers';
import { expect, test } from './harness';

type TraceEvent = { name: string; ts: number; dur?: number; pid: number; tid: number; ph: string };
const scriptEvents = new Set(['FunctionCall', 'EvaluateScript', 'EventDispatch', 'TimerFire', 'FireAnimationFrame', 'RunMicrotasks', 'FireIdleCallback']);

async function traceFrames(page: Page, cdp: CDPSession, run: () => Promise<void>) {
  const events: TraceEvent[] = [];
  const collect = ({ value }: { value: unknown[] }) => { events.push(...(value as TraceEvent[])); };
  cdp.on('Tracing.dataCollected', collect);
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing', transferMode: 'ReportEvents' });
  await page.evaluate(() => {
    const win = window as Window & { boardTrace?: number };
    const mark = () => {
      performance.mark('tessera-board-frame');
      win.boardTrace = requestAnimationFrame(mark);
    };
    mark();
  });
  await run();
  await page.evaluate(() => cancelAnimationFrame((window as Window & { boardTrace?: number }).boardTrace ?? 0));
  const done = new Promise<void>((resolve) => cdp.once('Tracing.tracingComplete', () => resolve()));
  await cdp.send('Tracing.end');
  await done;
  cdp.off('Tracing.dataCollected', collect);
  const marks = events.filter((e) => e.name === 'tessera-board-frame' && !e.dur).sort((a, b) => a.ts - b.ts);
  const scripts = events.filter((e) => e.ph === 'X' && e.dur && e.pid === marks[0]?.pid && e.tid === marks[0]?.tid && scriptEvents.has(e.name))
    .sort((a, b) => a.ts - b.ts);
  const frames = marks.slice(0, -1).map((start, i) => {
    const end = marks[i + 1].ts;
    let elapsed = 0;
    let last = start.ts;
    for (const script of scripts) {
      if (script.ts >= end) break;
      const lo = Math.max(last, script.ts);
      const hi = Math.min(end, script.ts + script.dur!);
      if (hi > lo) {
        elapsed += hi - lo;
        last = hi;
      }
    }
    return { frame: (end - start.ts) / 1000, script: elapsed / 1000 };
  });
  expect(frames.length).toBeGreaterThan(20);
  const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length * 0.95)];
  return {
    frames: frames.length,
    frameP95: p95(frames.map((f) => f.frame)),
    scriptP95: p95(frames.map((f) => f.script)),
    scriptMax: Math.max(...frames.map((f) => f.script)),
  };
}

test('renders, scrolls and drags a board over 10,000 notes @perf', async ({ app: page, context }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  const config = (folder: string) => `filters: { and: ['file.inFolder("${folder}")', 'file.ext == "md"'] }
views:
  - type: kanban
    name: Flight board
    groupBy: { property: status, direction: ASC }
    order: [file.name, points, priority]
    summaries: { points: Sum }
`;
  await seed(page, { 'Warmup.md': '---\nstatus: Alpha\n---\n# Warmup\n', 'Warmup.base': config('').replace('file.inFolder("")', 'file.name == "Warmup.md"') });
  await page.evaluate(async (base) => {
    const app = window.__tessera!;
    await app.fs.writeText('Flight board.base', base);
    for (let start = 0; start < 10_000; start += 100) {
      await Promise.all(Array.from({ length: 100 }, (_, j) => {
        const i = start + j;
        const status = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'][i < 5000 ? 0 : 1 + (i % 5)];
        return app.fs.writeText(`Flights/Flight ${String(i).padStart(5, '0')}.md`, `---\nstatus: ${status}\npoints: ${i % 12}\npriority: ${i % 2 ? 'High' : 'Low'}\n---\n# Flight ${i}\n`);
      }));
    }
  }, config('Flights'));
  await page.reload();
  await page.waitForSelector('.ws-root', { timeout: 60_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await openFile(page, 'Warmup.base');
  await expect(page.locator('.db-board')).toBeVisible();
  const render = await page.evaluate(async () => {
    const app = window.__tessera!;
    const start = performance.now();
    await app.workspace.openFile('Flight board.base');
    while (!document.querySelector('.db-card[aria-label="Flight 00000"]')) await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return performance.now() - start;
  });
  const upgraded = await page.locator('.db-board-shell').count() > 0;
  const largest = page.locator('.db-lane').filter({ has: page.getByText('Alpha', { exact: true }) }).locator('.db-lane-body');
  await expect(largest).toBeVisible();
  const cdp = await context.newCDPSession(page);
  const scroll = await traceFrames(page, cdp, () => largest.evaluate(async (el) => {
    for (let i = 0; i < 60; i++) {
      await new Promise(requestAnimationFrame);
      el.scrollTop = (i < 30 ? i : 60 - i) * 72;
    }
    el.scrollTop = 0;
  }));
  const first = largest.locator('.db-card').first();
  await expect(first).toHaveAttribute('aria-label', 'Flight 00000');
  const b = (await first.boundingBox())!;
  const target = (await largest.boundingBox())!;
  const sourceX = upgraded ? (await first.locator('.db-card-title').boundingBox())!.x + 50 : b.x + 50;
  const sourceY = upgraded ? (await first.locator('.db-card-title').boundingBox())!.y + 16 : b.y + 16;
  await page.mouse.move(sourceX, sourceY);
  await page.mouse.down();
  const drag = await traceFrames(page, cdp, async () => {
    for (let i = 0; i < 48; i++) {
      await page.evaluate(() => new Promise(requestAnimationFrame));
      await page.mouse.move(sourceX + (i % 24) * 2, Math.min(target.y + target.height - 16, sourceY + 8 + i * 10));
    }
  });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  console.log(JSON.stringify({ build: upgraded ? 'upgrade' : 'baseline', notes: 10_000, lanes: 6, largest: 5_000, render, scroll, drag }));
  if (upgraded) {
    expect(scroll.scriptMax).toBeLessThan(8);
    expect(drag.scriptMax).toBeLessThan(8);
    await largest.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(largest.locator('.db-card').last()).toHaveAttribute('aria-label', 'Flight 04999');
    expect(await largest.locator('.db-card').count()).toBeLessThan(24);
  }
});
