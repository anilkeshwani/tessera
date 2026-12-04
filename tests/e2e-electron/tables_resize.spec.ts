import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, launch, tempDir, waitForWorkspace } from './electron_harness';

test('resizes a table from the middle of a column boundary', async () => {
  buildApp();
  const vault = tempDir('table-resize');
  mkdirSync(join(vault, '.tessera'));
  writeFileSync(join(vault, '.tessera/settings.json'), JSON.stringify({ editor: { defaultMode: 'live' } }));
  writeFileSync(join(vault, 'Invented observations.md'), '| Station | Observation |\n| --- | --- |\n' + Array.from({ length: 7 }, (_, i) => `| Inlet ${i} | An invented observation describes the quiet shoreline and the water level during a morning survey. |`).join('\n'));
  const running = await launch({ vault });
  try {
    await running.page.route(/^https?:\/\//, route => route.abort());
    await waitForWorkspace(running.page);
    await running.page.evaluate(async () => { await window.__tessera!.workspace.openFile('Invented observations.md'); });
    const edge = running.page.getByRole('separator', { name: 'Resize column 1', exact: true });
    await expect(edge).toBeAttached();
    const box = (await edge.boundingBox())!;
    const row = (await running.page.locator('.lp-cell[data-row="2"][data-col="0"]').boundingBox())!;
    const width = () => running.page.locator('.lp-table-widget:visible col').first().evaluate(el => el.getBoundingClientRect().width);
    const before = await width(), x = box.x + box.width / 2, y = row.y + row.height / 2;
    expect(box.width).toBeGreaterThanOrEqual(8);
    expect(box.y + box.height).toBeGreaterThan(y);
    await running.page.mouse.move(x, y); await running.page.mouse.down();
    await running.page.mouse.move(x + 90, y, { steps: 15 }); await running.page.mouse.up();
    await expect.poll(width).toBeCloseTo(before + 90, 0);
    await running.page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
    await expect(running.page.locator('.md-reading .lp-table')).toBeVisible();
    await expect.poll(width).toBeCloseTo(before + 90, 0);
  } finally {
    await running.app.close();
    rmSync(vault, { recursive: true, force: true }); rmSync(running.userData, { recursive: true, force: true });
  }
});
