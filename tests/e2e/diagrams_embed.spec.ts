import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boot, expect, seed, test } from './panes_harness';

test.describe('diagram embeds', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('a note shows an embedded diagram and one of its pages as images', async ({ app: page }) => {
    const external: string[] = [];
    page.context().on('request', (r) => {
      if (!/^(http:\/\/localhost:4173\/|data:|blob:)/.test(r.url())) external.push(r.url());
    });
    await boot(page);
    const diagram = await readFile(join(process.cwd(), 'tests/fixtures/diagrams/compare_old.drawio'), 'utf8');
    await seed(page, { 'Shore.drawio': diagram, 'Plan.md': '# Plan\n\n![[Shore.drawio]]\n\n![[Shore.drawio#Notes]]\n\n![[Shore.drawio#Nope]]\n' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Plan.md', { state: { mode: 'reading' } }));
    // The live preview editor stays in the DOM, hidden behind reading view; its embeds do not render.
    const imgs = page.locator('.dg-embed-img');
    await expect(imgs).toHaveCount(2, { timeout: 30_000 });
    await expect(page.locator('.cm-editor .dg-embed')).not.toHaveCount(0);
    await expect(page.locator('.cm-editor .dg-embed-img')).toHaveCount(0);
    await expect(imgs.first()).toHaveAttribute('src', /^data:image\/svg\+xml/);
    await expect(imgs.nth(1)).toHaveAttribute('alt', 'Diagram Shore.drawio, page Notes');
    // The first embed draws the first page's labels; the second draws only the Notes page.
    const svg = async (i: number) => decodeURIComponent((await imgs.nth(i).getAttribute('src'))!.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
    expect(await svg(0)).toContain('Legacy job');
    expect(await svg(1)).toContain('Draft');
    expect(await svg(1)).not.toContain('Legacy job');
    // The image is sized to the drawing; a collapsed view box shows nothing.
    const box = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(await svg(0));
    expect(Number(box?.[1])).toBeGreaterThan(50);
    expect(Number(box?.[2])).toBeGreaterThan(20);
    expect((await imgs.first().boundingBox())!.height).toBeGreaterThan(20);
    await expect(page.locator('.dg-embed-message')).toHaveText('"Nope" is not a page of "Shore.drawio".');
    // A theme change redraws the visible embeds with the new colors.
    const before = await imgs.first().getAttribute('src');
    await page.evaluate(() => document.body.classList.toggle('theme-dark'));
    await expect.poll(() => imgs.first().getAttribute('src'), { timeout: 15_000 }).not.toBe(before);
    await page.evaluate(() => document.body.classList.toggle('theme-dark'));
    // Clicking the preview opens the diagram.
    await imgs.first().click();
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    expect(external).toEqual([]);
  });

  test('HTML export includes the embedded diagram as an image', async ({ app: page }, info) => {
    await boot(page);
    const diagram = await readFile(join(process.cwd(), 'tests/fixtures/diagrams/compare_old.drawio'), 'utf8');
    await seed(page, { 'Shore.drawio': diagram, 'Plan.md': '# Plan\n\n![[Shore.drawio#Notes]]\n' });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Plan.md'));
    await expect(page.locator('.cm-content')).toBeVisible();
    const downloaded = page.waitForEvent('download');
    await page.evaluate(() => window.__tessera!.commands.execute('export:note-html'));
    const path = info.outputPath('plan.html');
    await (await downloaded).saveAs(path);
    const html = await readFile(path, 'utf8');
    const src = /<img[^>]*class="dg-embed-img"[^>]*src="([^"]+)"/.exec(html)?.[1] ?? /<img[^>]*src="([^"]+)"[^>]*class="dg-embed-img"/.exec(html)?.[1];
    expect(src, 'diagram image in the export').toMatch(/^data:image\/svg\+xml/);
    expect(decodeURIComponent(src!.replace(/&amp;/g, '&'))).toContain('Draft');
  });

  test.describe('renderer frame lifetime', () => {
    const renderer = '.dg-embed-renderer';

    test('the hidden renderer frame is released 60 s after the last embed leaves the screen', async ({ app: page }) => {
      await page.clock.install();
      await boot(page);
      const diagram = await readFile(join(process.cwd(), 'tests/fixtures/diagrams/compare_old.drawio'), 'utf8');
      await seed(page, { 'Shore.drawio': diagram, 'Plan.md': '# Plan\n\n![[Shore.drawio]]\n' });
      await page.evaluate(() => window.__tessera!.workspace.openFile('Plan.md', { state: { mode: 'reading' } }));
      await expect(page.locator('.dg-embed-img')).toHaveCount(1, { timeout: 60_000 });
      await expect(page.locator(renderer)).toHaveCount(1);
      await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.close());
      await expect(page.locator('.dg-embed')).toHaveCount(0);
      // Not yet: the frame stays warm for the next embed.
      await page.clock.fastForward(50_000);
      await expect(page.locator(renderer)).toHaveCount(1);
      await page.clock.fastForward(11_000);
      await expect(page.locator(renderer)).toHaveCount(0);
    });

    test('a renderer frame that never starts is replaced after 20 s and the embed says so', async ({ app: page }) => {
      await page.clock.install();
      await boot(page);
      const diagram = await readFile(join(process.cwd(), 'tests/fixtures/diagrams/compare_old.drawio'), 'utf8');
      await seed(page, { 'Shore.drawio': diagram, 'Plan.md': '# Plan\n\n![[Shore.drawio]]\n' });
      // The engine document never arrives, so the frame never reports ready.
      await page.route('**/diagrams/frame.html*', () => {});
      await page.evaluate(() => window.__tessera!.workspace.openFile('Plan.md', { state: { mode: 'reading' } }));
      await expect(page.locator(renderer)).toHaveCount(1, { timeout: 30_000 });
      await page.clock.fastForward(19_000);
      await expect(page.locator(renderer)).toHaveCount(1);
      await page.clock.fastForward(2_000);
      await expect(page.locator(renderer)).toHaveCount(0);
      await expect(page.locator('.dg-embed-message')).toContainText('took too long to draw');
    });
  });
});
