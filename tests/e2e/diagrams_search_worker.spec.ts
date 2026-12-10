import { boot, expect, seed, test } from './panes_harness';

const DIAGRAM = `<mxfile><diagram id="p" name="Harbor page"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" value="Lighthouse keeper" vertex="1" parent="1"><mxGeometry width="80" height="40" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

test.describe('diagram search text', () => {
  test('the page hands raw XML to the search worker, which turns it into labels', async ({ app: page }) => {
    // Records the `set` messages the page posts to any worker, before the app starts.
    await page.addInitScript(() => {
      const sent: { path: string; text: string }[] = [];
      (window as unknown as { __sentToWorkers: typeof sent }).__sentToWorkers = sent;
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, msg: unknown, ...rest: unknown[]) {
        const m = msg as { type?: string; items?: { path: string; text?: string | null }[] } | null;
        if (m?.type === 'set') for (const it of m.items ?? []) if (/\.drawio$/.test(it.path) && typeof it.text === 'string') sent.push({ path: it.path, text: it.text });
        return (post as (...a: unknown[]) => void).call(this, msg, ...rest);
      };
    });
    await boot(page);
    await seed(page, { 'Harbor.drawio': DIAGRAM });
    expect(await page.evaluate(() => (window.__tessera!.search as unknown as { stats: { backend: string } }).stats.backend)).toBe('worker');
    await expect.poll(() => page.evaluate(() => (window as unknown as { __sentToWorkers: unknown[] }).__sentToWorkers.length), { timeout: 20_000 }).toBeGreaterThan(0);
    const sent = await page.evaluate(() => (window as unknown as { __sentToWorkers: { path: string; text: string }[] }).__sentToWorkers);
    for (const s of sent) expect(s.text.trimStart().startsWith('<mxfile'), `main thread sent converted text for ${s.path}`).toBe(true);
    // The worker's index holds the labels, so a search for one finds the diagram.
    // XML markup is not searchable text; the raw file would match this.
    await expect.poll(async () => (await page.evaluate(() => window.__tessera!.search.search('mxGraphModel'))).length, { timeout: 20_000 }).toBe(0);
    await expect.poll(async () => (await page.evaluate(() => window.__tessera!.search.search('Lighthouse'))).map((r: { path: string }) => r.path), { timeout: 20_000 }).toContain('Harbor.drawio');
  });
});
