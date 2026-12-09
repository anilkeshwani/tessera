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
    const imgs = page.locator('.dg-embed-img:visible');
    await expect(imgs).toHaveCount(2, { timeout: 30_000 });
    await expect(imgs.first()).toHaveAttribute('src', /^data:image\/svg\+xml/);
    await expect(imgs.nth(1)).toHaveAttribute('alt', 'Diagram Shore.drawio, page Notes');
    // The first embed draws the first page's labels; the second draws only the Notes page.
    const svg = async (i: number) => decodeURIComponent((await imgs.nth(i).getAttribute('src'))!.replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
    expect(await svg(0)).toContain('Legacy job');
    expect(await svg(1)).toContain('Draft');
    expect(await svg(1)).not.toContain('Legacy job');
    await expect(page.locator('.dg-embed-message:visible')).toHaveText('"Nope" is not a page of "Shore.drawio".');
    // Clicking the preview opens the diagram.
    await imgs.first().click();
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    expect(external).toEqual([]);
  });
});
