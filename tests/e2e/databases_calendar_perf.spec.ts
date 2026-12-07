import type { CDPSession, Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, seed } from './databases_helpers';

type TraceEvent = { name: string; ts: number; tts?: number; dur?: number; tdur?: number; pid: number; tid: number; ph: string };
const scripts = new Set(['FunctionCall', 'EvaluateScript', 'EventDispatch', 'TimerFire', 'FireAnimationFrame', 'RunMicrotasks', 'FireIdleCallback']);

async function trace(page: Page, cdp: CDPSession, run: () => Promise<void>) {
  const events: TraceEvent[] = [];
  const collect = ({ value }: { value: unknown[] }) => { events.push(...value as TraceEvent[]); };
  cdp.on('Tracing.dataCollected', collect);
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing', transferMode: 'ReportEvents' });
  await page.evaluate(() => {
    const timer = window as Window & { calFrame?: number };
    const frame = () => {
      performance.mark('database-calendar-frame');
      timer.calFrame = requestAnimationFrame(frame);
    };
    frame();
  });
  await run();
  await page.evaluate(() => cancelAnimationFrame((window as Window & { calFrame?: number }).calFrame ?? 0));
  const complete = new Promise<void>((resolve) => cdp.once('Tracing.tracingComplete', () => resolve()));
  await cdp.send('Tracing.end');
  await complete;
  cdp.off('Tracing.dataCollected', collect);
  const marks = events.filter((e) => e.name === 'database-calendar-frame' && !e.dur).sort((a, b) => a.ts - b.ts);
  const work = events.filter((e) => e.ph === 'X' && e.dur && e.pid === marks[0]?.pid && e.tid === marks[0]?.tid && scripts.has(e.name)).sort((a, b) => a.ts - b.ts);
  const threadClock = marks.every((event) => event.tts !== undefined) && work.every((event) => event.tts !== undefined && event.tdur !== undefined);
  // A renderer task can be descheduled during its wall interval. Thread timestamps isolate scripting.
  const stamp = (event: TraceEvent) => threadClock ? event.tts! : event.ts;
  const duration = (event: TraceEvent) => threadClock ? event.tdur! : event.dur!;
  let cursor = 0;
  const times = marks.slice(0, -1).map((mark, i) => {
    const end = stamp(marks[i + 1]);
    let total = 0;
    let previous = stamp(mark);
    while (work[cursor] && stamp(work[cursor]) + duration(work[cursor]) <= previous) cursor++;
    for (let j = cursor; work[j] && stamp(work[j]) < end; j++) {
      const from = Math.max(previous, stamp(work[j]));
      const to = Math.min(end, stamp(work[j]) + duration(work[j]));
      if (to <= from) continue;
      total += to - from;
      previous = to;
    }
    return { frame: (marks[i + 1].ts - mark.ts) / 1000, script: total / 1000 };
  });
  expect(times.length).toBeGreaterThan(3);
  const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length * 0.95)];
  return { frames: times.length, scriptClock: threadClock ? 'thread' : 'wall', frameP95: p95(times.map((t) => t.frame)),
    scriptP95: p95(times.map((t) => t.script)), scriptMax: Math.max(...times.map((t) => t.script)) };
}

test('indexes 10,000 notes and measures indexed calendar navigation and pointer frames @perf', async ({ app: page, context }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  const config = (folder: string) => `filters: { and: ['file.inFolder("${folder}")', 'file.ext == "md"'] }
views:
  - type: calendar
    name: Calendar
    order: [file.name, seats, status]
    summaries: { seats: Sum }
    tessera:
      calendar: { date: note.start, end: note.end, day: 2026-06-14, color: note.status }
`;
  await seed(page, { 'Warmup/Entry.md': '---\nstart: 2026-06-01\n---\n# Entry\n', 'Warmup.base': config('Warmup') });
  await page.evaluate(async (base) => {
    const app = window.__tessera!;
    await app.fs.writeText('Sessions.base', base);
    for (let start = 0; start < 10_000; start += 100) {
      await Promise.all(Array.from({ length: 100 }, (_, j) => {
        const i = start + j;
        const month = i < 5000 ? 6 : 7;
        const day = 1 + i % 28;
        const date = `2026-0${month}-${String(day).padStart(2, '0')}`;
        const end = i % 5 === 0 ? `end: 2026-0${month}-${String(day + 2).padStart(2, '0')}\n` : '';
        return app.fs.writeText(`Sessions/Session ${String(i).padStart(5, '0')}.md`, `---\nstart: ${date}\n${end}seats: 2\nstatus: ${i % 2 ? 'Draft' : 'Confirmed'}\n---\n# Session ${i}\n`);
      }));
    }
  }, config('Sessions'));
  await page.reload();
  await page.waitForSelector('.ws-root', { timeout: 60_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(async () => {
    const metadata = window.__tessera!.metadata;
    await metadata.ready;
    await (metadata as typeof metadata & { idle: () => Promise<void> }).idle();
  });
  await page.waitForFunction(() => (window.__tessera!.metadata.propertyNames().get('start')?.count ?? 0) >= 10_001, undefined, { timeout: 60_000 });
  await openFile(page, 'Warmup.base');
  await expect(page.locator('.db-cal-entry')).toBeVisible();
  const cdp = await context.newCDPSession(page);
  let firstRender = 0;
  const cold = await trace(page, cdp, async () => {
    firstRender = await page.evaluate(async () => {
      const start = performance.now();
      await window.__tessera!.workspace.openFile('Sessions.base');
      while (!document.querySelector('[data-calendar-entry="Sessions/Session 00000.md"]')) await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return performance.now() - start;
    });
    await page.evaluate(async () => {
      for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    });
  });
  const cal = page.locator('.db-cal');
  await expect(cal.getByText('5,000 entries')).toBeVisible();
  const render = await trace(page, cdp, async () => {
    await page.evaluate(async () => {
      const next = document.querySelector<HTMLButtonElement>('[aria-label="Next month"]')!;
      const previous = document.querySelector<HTMLButtonElement>('[aria-label="Previous month"]')!;
      for (let i = 0; i < 12; i++) {
        (i % 2 ? previous : next).click();
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      }
    });
  });
  await expect(cal.getByText('5,000 entries')).toBeVisible();
  expect(await cal.locator('.db-cal-entry').count()).toBeLessThanOrEqual(126);
  const entry = cal.getByRole('button', { name: 'Session 00000', exact: true }).first();
  await expect(entry).toBeVisible();
  const rect = (await entry.boundingBox())!;
  const target = (await cal.locator('[data-calendar-date="2026-06-09"]').boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  const drag = await trace(page, cdp, async () => {
    for (let i = 0; i < 30; i++) {
      await page.mouse.move(target.x + target.width * (i % 2 ? 0.3 : 0.6), target.y + 45 + (i % 3) * 4);
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
  });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  console.log(JSON.stringify({ notes: 10_000, entriesPerMonth: 5000, firstRender, cold, period: render, drag }));
  expect(render.scriptMax).toBeLessThan(16);
  expect(drag.scriptMax).toBeLessThan(16);
});
