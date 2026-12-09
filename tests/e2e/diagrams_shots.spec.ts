import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { demoVaultFiles } from '../../src/platform/demoVault';
import { expect, test } from './harness';
import { boot, closeOverlays, pickTheme, type Scheme, type SkinId } from './skin_acceptance_support';

/*
 * Screenshots of the diagram editor for design review, in every skin and scheme: an empty new
 * diagram, a diagram drawn with default styles, the shape library and the demo diagrams. Runs only
 * with DIAGRAM_SHOTS set to an output folder.
 */
const OUT = process.env.DIAGRAM_SHOTS ?? '';
test.skip(!OUT, 'set DIAGRAM_SHOTS to an output folder');
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const THEMES: ('' | SkinId)[] = ['mosaic', 'editorial', 'instrument', ''];
const SKINS = (process.env.DIAGRAM_SHOTS_SKINS ?? '').split(',').filter(Boolean);
const NEW = '<mxfile host="Tessera"><diagram id="page-1" name="Page 1"><mxGraphModel grid="1" gridSize="10" page="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

async function openDiagram(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(600);
}

const call = (page: Page, method: string, ...args: unknown[]) =>
  page.evaluate(([m, a]) => {
    const stage = [...document.querySelectorAll<HTMLElement & { dgSession?: { engine: { call: (m: string, ...a: unknown[]) => Promise<unknown> } } }>('.dg-stage')].find((s) => s.offsetParent);
    return stage!.dgSession!.engine.call(m as string, ...(a as unknown[]));
  }, [method, args] as const);

const rect = (title: string) => ({
  id: 'shot:rect', title, tags: '', width: 140, height: 64,
  xml: `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="${title}" style="rounded=1;whiteSpace=wrap;html=1;" vertex="1" parent="1"><mxGeometry width="140" height="64" as="geometry"/></mxCell></root></mxGraphModel>`,
});

for (const scheme of ['light', 'dark'] as const) {
  for (const theme of THEMES) {
    const name = theme || 'vanilla';
    if (SKINS.length && !SKINS.includes(name)) continue;
    test(`diagram shots: ${name} (${scheme})`, async ({ app: page }) => {
      test.setTimeout(180_000);
      mkdirSync(OUT, { recursive: true });
      const shot = async (what: string) => {
        // A pointer left on the rail would keep its tooltip in every later picture.
        await page.mouse.move(700, 880);
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(OUT, `${name}-${scheme}-${what}.png`) });
      };
      await boot(page, scheme as Scheme);
      await pickTheme(page, theme ? (`builtin:${theme}` as const) : '');
      const demo = demoVaultFiles(new Date('2026-12-01T10:00:00Z'));
      const diagrams = Object.keys(demo).filter((p) => p.endsWith('.drawio'));
      await page.evaluate(
        async ([files, empty]) => {
          const v = window.__tessera!.vault;
          for (const [p, t] of Object.entries(files)) {
            const dir = p.split('/').slice(0, -1).join('/');
            if (dir && !v.exists(dir)) await v.createFolder(dir).catch(() => {});
            await v.create(p, t);
          }
          await v.create('Empty.drawio', empty);
          await v.create('Drawn.drawio', empty);
        },
        [Object.fromEntries(diagrams.map((p) => [p, demo[p] as string])), NEW] as const,
      );
      await closeOverlays(page);

      await openDiagram(page, 'Empty.drawio');
      await shot('empty');

      await openDiagram(page, 'Drawn.drawio');
      await call(page, 'insert', rect('Collect'), { x: 380, y: 300 });
      await call(page, 'connect', 'right');
      await call(page, 'connect', 'down');
      await call(page, 'action', 'selectNone');
      await page.waitForTimeout(400);
      await shot('drawn');
      await page.locator('.dg-rail-btn[data-tool="shapes"]').click();
      await page.waitForTimeout(1500);
      await shot('library');
      await page.locator('.dg-rail-btn[data-tool="shapes"]').click();
      await call(page, 'action', 'selectAll');
      await page.waitForTimeout(400);
      await shot('selected');

      // The style panel for a shape and for a connector, the replace row and the arrange dialogs.
      const run = (id: string) => page.evaluate((c) => window.__tessera!.commands.execute(c), id);
      const settle = () => page.waitForTimeout(500);
      await call(page, 'action', 'selectVertices');
      if (!(await page.locator('.dg-inspector').isVisible())) await run('diagrams:toggle-style-panel');
      await call(page, 'action', 'selectNone');
      await call(page, 'action', 'selectVertices');
      await settle();
      await shot('style-shape');
      await call(page, 'action', 'selectEdges');
      await settle();
      await shot('style-connector');
      await call(page, 'action', 'selectNone');
      await run('diagrams:find');
      await page.getByLabel('Find in diagram').fill('Collect');
      await page.getByLabel('Toggle replace').click();
      await page.getByLabel('Replace with').fill('Gather');
      await settle();
      await shot('replace');
      await page.getByLabel('Close find').click();
      await run('diagrams:arrange-layout');
      await page.waitForTimeout(1500);
      await shot('layout');
      await page.keyboard.press('Escape');
      await run('diagrams:insert-mermaid');
      await page.waitForTimeout(800);
      await shot('mermaid');
      await page.keyboard.press('Escape');

      // Tessera's own dialogs and panels.
      for (const [id, what] of [['diagrams:page-setup', 'page-setup'], ['diagrams:editor-settings', 'editor-settings'],
        ['diagrams:insert-template', 'templates'], ['diagrams:print', 'print'], ['diagrams:properties', 'properties']] as const) {
        await run(id);
        await page.waitForTimeout(1200);
        await shot(what);
        await page.keyboard.press('Escape');
        await settle();
      }
      const firstShape = (await call(page, 'getXml') as string).match(/<mxCell id="([^"]+)"[^>]*vertex="1"/)?.[1] ?? '';
      const selectFirst = () => call(page, 'reveal', firstShape, undefined, { select: true, flash: false });
      await selectFirst();
      for (const [id, what] of [['diagrams:edit-data', 'edit-data'], ['diagrams:edit-geometry', 'geometry'], ['diagrams:edit-link', 'edit-link']] as const) {
        await selectFirst();
        await run(id);
        await page.waitForTimeout(800);
        await shot(what);
        await page.keyboard.press('Escape');
        await settle();
      }
      await run('diagrams:toggle-tags');
      await settle();
      await shot('tags');
      await run('diagrams:toggle-tags');
      await run('diagrams:toggle-text-panel');
      await page.waitForTimeout(800);
      await shot('text-panel');
      await run('diagrams:toggle-text-panel');
      await selectFirst();
      await call(page, 'editLabel');
      await page.waitForTimeout(800);
      await shot('text-toolbar');
      await page.keyboard.press('Escape');
      await settle();
      await page.locator('.dg-top button[aria-label="More"]:visible').click();
      await page.waitForTimeout(400);
      await shot('more-menu');
      await page.keyboard.press('Escape');

      for (const p of diagrams) {
        await openDiagram(page, p);
        await shot(`demo-${p.replace(/^.*\//, '').replace(/\.drawio$/, '').replace(/\W+/g, '-').toLowerCase()}`);
      }
    });
  }
}
