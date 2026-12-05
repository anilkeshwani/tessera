import { boot, expect, reveal, test } from './panes_harness';
import type { FsEvent } from '@/core/fs/VaultFS';

test('measures attachment cleanup and ordinary search on 10000 synthetic notes @perf', async ({ app: page }) => {
  test.setTimeout(240000);
  await boot(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    for (const entry of app.vault.files()) await app.vault.delete(entry.path, 'permanent');
    const changes: FsEvent[] = [];
    for (let i = 0; i < 12000; i += 48) await Promise.all(Array.from({ length: Math.min(48, 12000 - i) }, async (_, offset) => {
      const n = i + offset;
      const path = n < 10000 ? `Bench/Note ${n}.md` : `assets/Image ${n - 10000}.png`;
      const text = n < 10000 ? `---\ntitle: Note ${n}\n---\n# Note ${n}\n\n![[assets/Image ${n % 1000}.png]]\n` : 'synthetic image';
      changes.push({ type: 'create', path, stat: await app.fs.writeText(path, text) });
    }));
    for (let i = 0; i < 5; i++) {
      const path = `Gallery ${i}.base`;
      const text = `filters: file.ext == "md"\nformulas:\n  link: file.asLink(if(title, title, file.name))\n  cover: 'image("assets/" + "Image ${i}.png")'\nviews:\n  - type: table\n    name: Notes\n`;
      changes.push({ type: 'create', path, stat: await app.fs.writeText(path, text) });
    }
    app.vault.applyExternalChanges(changes);
    await app.metadata.ready;
    await (app.metadata as unknown as { idle(): Promise<void> }).idle();
  });
  await page.evaluate(() => window.__tessera!.commands.execute('attachments:find-unused'));
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled({ timeout: 120000 });
  console.log('Attachment browser benchmark', await page.locator('.att-view').evaluate((el) => ({ elapsedMs: Number(el.getAttribute('data-scan-ms')), maxSliceMs: Number(el.getAttribute('data-scan-slice-ms')), result: el.querySelector('.att-header p')?.textContent, renderedRows: el.querySelectorAll('.att-row').length })));
  await reveal(page, 'search');
  await page.getByRole('textbox', { name: 'Search query' }).fill('Note path:Bench');
  await page.getByTestId('replace-toggle').click();
  await page.getByTestId('replace-input').fill('Entry');
  await page.evaluate(() => {
    const app = window.__tessera!;
    const w = window as unknown as { searchProbe: { reads: number; searches: number[] }; stopProbe(): void };
    w.searchProbe = { reads: 0, searches: [] };
    const read = app.fs.readTextMany.bind(app.fs);
    const search = app.search.search.bind(app.search);
    app.fs.readTextMany = (paths) => { w.searchProbe.reads += paths.length; return read(paths); };
    app.search.search = async (...args) => {
      const start = performance.now();
      const result = await search(...args);
      w.searchProbe.searches.push(performance.now() - start);
      return result;
    };
    w.stopProbe = () => { app.fs.readTextMany = read; app.search.search = search; };
  });
  for (const query of ['Note path:Bench', 'Note 12 path:Bench', 'Note path:Bench']) {
    await page.getByRole('textbox', { name: 'Search query' }).fill(query);
    await page.waitForTimeout(1500);
  }
  const measured = await page.evaluate(() => {
    const w = window as unknown as { searchProbe: { reads: number; searches: number[] }; stopProbe(): void };
    w.stopProbe();
    return w.searchProbe;
  });
  console.log('Ordinary search with replace row open', measured);
  expect(measured.reads).toBe(0);
});
