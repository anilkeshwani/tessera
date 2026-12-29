import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, makeSmokeVault, shoot, waitForWorkspace } from './electron_harness';

// Opt-in: TESSERA_APP_BINARY=release/mac-arm64/Tessera.app/Contents/MacOS/Tessera npm run test:electron -- -g packaged
const binary = process.env.TESSERA_APP_BINARY;
test.skip(!binary, 'set TESSERA_APP_BINARY to a packaged Tessera binary');

test('packaged app opens a vault, renders notes and saves', async () => {
  const vault = makeSmokeVault(30);
  const { app, page, logs } = await launch({ vault });
  await waitForWorkspace(page);
  expect(await app.evaluate(({ app: a }) => a.isPackaged)).toBe(true);
  await expect(page.locator('.fx-row[data-path="Smoke note.md"]')).toBeVisible();
  await page.evaluate(() => window.__tessera!.workspace.openFile('CSP note.md'));
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
  await page.waitForSelector('.katex', { state: 'attached', timeout: 15_000 });
  await page.waitForTimeout(2500);
  expect(await page.evaluate(() => [...document.querySelectorAll('img')].some((i) => /pic\.png/.test(i.src) && i.naturalWidth === 2))).toBe(true);
  await shoot(page, app, '07-packaged-app');
  await page.evaluate(() => window.__tessera!.workspace.openFile('Smoke note.md', { state: { mode: 'live' } }));
  const content = page.locator('.cm-content:visible').first();
  await content.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.type('Typed in the packaged app.');
  await expect.poll(() => readFileSync(join(vault, 'Smoke note.md'), 'utf8')).toContain('Typed in the packaged app.');
  expect(existsSync(join(vault, '.tessera'))).toBe(true);
  expect(logs.filter((l) => /Content Security Policy/.test(l) && !/inline event handler/.test(l))).toEqual([]);
  await app.close();
});
