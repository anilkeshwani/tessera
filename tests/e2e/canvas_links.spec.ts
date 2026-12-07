import { boot, expect, reveal, seed, test } from './panes_harness';

const board = JSON.stringify({
  nodes: [
    { id: 'card', type: 'text', text: 'Plan from [[Tide pools]]', x: 0, y: 0, width: 240, height: 120 },
    { id: 'file', type: 'file', file: 'Tide pools.md', x: 300, y: 0, width: 240, height: 120 },
  ],
  edges: [],
}, null, '\t');

test.describe('canvas links', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('lists a canvas as a backlink and updates it on rename', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Tide pools.md': '# Tide pools', 'Shore board.canvas': board });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tide pools.md'));
    await reveal(page, 'backlinks');
    await expect(page.locator('.bl-file', { hasText: 'Shore board' })).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.bl-ref')).toHaveCount(2);

    await page.evaluate(() => window.__tessera!.files.rename('Tide pools.md', 'Shore/Rock pools.md'));
    await expect.poll(async () => page.evaluate(async () => JSON.parse(await window.__tessera!.vault.read('Shore board.canvas'))), { timeout: 10_000 })
      .toMatchObject({ nodes: [{ text: 'Plan from [[Rock pools]]' }, { file: 'Shore/Rock pools.md' }] });
    const text = await page.evaluate(() => window.__tessera!.vault.read('Shore board.canvas'));
    expect(text).toContain('\n\t"nodes"');
  });
});
