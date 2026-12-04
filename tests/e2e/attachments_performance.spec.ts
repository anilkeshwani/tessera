import { test, expect } from './harness';
import { boot } from './skin_acceptance_support';
import type { FsEvent } from '@/core/fs/VaultFS';

test('scans 10000 notes and 5000 attachments in bounded slices @perf', async ({ app: page }) => {
  test.setTimeout(180_000);
  await boot(page, 'light');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    const changes: FsEvent[] = [];
    for (let batch = 0; batch < 15000; batch += 48) {
      await Promise.all(Array.from({ length: Math.min(48, 15000 - batch) }, async (_, offset) => {
        const i = batch + offset;
        const path = i < 10000 ? `Scan notes/Note ${i}.md` : `Scan assets/Image ${i - 10000}.png`;
        let text = i < 10000 ? `# Note ${i}\n\n![[Scan assets/Image ${i % 2500}.png]]\n\n\`![[Scan assets/Image ${i % 2500}.png]]\`\n` : 'synthetic image';
        if (i === 0) text += '\n![[Scan support/Gallery.base]] ![[Scan support/Board.canvas]]\n';
        const stat = await app.fs.writeText(path, text);
        changes.push({ type: 'create' as const, path, stat });
      }));
    }
    for (const [path, text] of [
      ['Scan support/Gallery.base', 'formulas:\n  cover: \'image("Scan assets/" + "Image 1.png")\'\n'],
      ['Scan support/Board.canvas', '{"nodes":[{"type":"file","file":"Scan assets/Image 0.png"}]}'],
    ]) changes.push({ type: 'create', path, stat: await app.fs.writeText(path, text) });
    app.vault.applyExternalChanges(changes);
  });
  await page.evaluate(() => window.__tessera!.commands.execute('attachments:find-unused'));
  await expect(page.locator('.att-view')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled({ timeout: 120_000 });
  const measured = await page.locator('.att-view').evaluate((el) => ({ elapsed: Number(el.getAttribute('data-scan-ms')), slice: Number(el.getAttribute('data-scan-slice-ms')), rows: el.querySelectorAll('.att-row').length, text: el.querySelector('.att-header p')?.textContent }));
  console.log('Attachment scan: ' + JSON.stringify(measured));
  expect(measured.text).toContain('2500 unused attachments');
  expect(measured.rows).toBeLessThan(50);
  expect(measured.slice).toBeLessThan(16);
});
