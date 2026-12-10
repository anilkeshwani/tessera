import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { boot, expect, ORIGIN, seed, test } from './panes_harness';

test.use({ serviceWorkers: 'allow' });

// After one online open the editor's dialogs and note embeds keep working when the connection drops:
// the editor fetches the dialog and embed code for the service worker to cache, and an embed draws
// with the started spare engine (the sandboxed frame's own files never pass through the worker).
test('a diagram dialog and an embed work offline after one online open', async ({ app: page, context }, info) => {
  test.skip(info.project.name !== 'desktop', 'one browser is enough');
  test.setTimeout(120_000);
  let offline = false;
  await context.route(`${ORIGIN}/**`, (route) => (offline ? route.abort('internetdisconnected') : route.fallback()));

  await boot(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  // The first load is not controlled by the worker it installed.
  await page.reload();
  await boot(page);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  const diagram = await readFile(join(process.cwd(), 'tests/fixtures/diagrams/compare_old.drawio'), 'utf8');
  await seed(page, { 'Shore.drawio': diagram, 'Plan.md': '# Plan\n\n![[Shore.drawio]]\n' });
  await page.evaluate(() => window.__tessera!.workspace.openFile('Shore.drawio'));
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  // The editor warms the caches in idle time; wait until the dialogs' code is stored.
  await expect
    .poll(() => page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
      return urls.some((u) => /\/assets\/lazy\/diagramDialogs-/.test(u));
    }), { timeout: 30_000 })
    .toBe(true);

  // A started spare engine draws the embed, since the frame's own files bypass the service worker.
  await expect(page.locator('.dg-spare iframe[data-ready]')).toHaveCount(1, { timeout: 30_000 });
  offline = true;
  await context.setOffline(true);
  await page.evaluate(() => window.__tessera!.commands.execute('diagrams:page-setup'));
  await expect(page.locator('.dg-settings-body')).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('Escape');

  await page.evaluate(() => window.__tessera!.workspace.openFile('Plan.md', { state: { mode: 'reading' } }));
  await expect(page.locator('.dg-embed-img')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.dg-embed-img').first()).toHaveAttribute('src', /^data:image\/svg\+xml/);
  await context.setOffline(false);
});
