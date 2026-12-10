import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Page } from '@playwright/test';
import { demoVaultFiles } from '../../src/platform/demoVault';
import { expect, test } from './harness';
import { boot, closeOverlays, pickTheme, type Scheme, type SkinId } from './skin_acceptance_support';

/*
 * Screenshots of the twelve demo diagrams (six in the demo vault, six Northlight files) for design
 * review, fitted in a 1440 x 900 window with the style panel open. Runs only with DIAGRAM_SHOTS set
 * to an output folder; DIAGRAM_SHOTS_SKINS, DIAGRAM_SHOTS_SCHEMES and DIAGRAM_SHOTS_ONLY (a
 * substring of the path) narrow the run. Each run writes the fitted zoom per picture to zoom.json.
 */
const OUT = process.env.DIAGRAM_SHOTS ?? '';
test.skip(!OUT, 'set DIAGRAM_SHOTS to an output folder');
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

const THEMES: ('' | SkinId)[] = ['mosaic', 'editorial', 'instrument', ''];
const list = (v: string | undefined) => (v ?? '').split(',').filter(Boolean);
const SKINS = list(process.env.DIAGRAM_SHOTS_SKINS);
const SCHEMES = list(process.env.DIAGRAM_SHOTS_SCHEMES);
const ONLY = process.env.DIAGRAM_SHOTS_ONLY ?? '';

function northlightFiles(): Record<string, string> {
  const root = join(process.cwd(), 'scripts/northlight_diagrams');
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.drawio')) out[`Northlight/${relative(root, p)}`] = readFileSync(p, 'utf8');
    }
  };
  walk(root);
  return out;
}

async function openDiagram(page: Page, path: string): Promise<string> {
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
  await expect(page.locator('.dg-rail:visible')).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(900);
  return (await page.locator('.dg-zoom-label:visible').textContent())?.trim() ?? '';
}

for (const scheme of ['light', 'dark'] as const) {
  for (const theme of THEMES) {
    const name = theme || 'vanilla';
    if (SKINS.length && !SKINS.includes(name)) continue;
    if (SCHEMES.length && !SCHEMES.includes(scheme)) continue;
    test(`demo diagram shots: ${name} (${scheme})`, async ({ app: page }) => {
      test.setTimeout(240_000);
      mkdirSync(OUT, { recursive: true });
      await boot(page, scheme as Scheme);
      await pickTheme(page, theme ? (`builtin:${theme}` as const) : '');
      const demo = demoVaultFiles(new Date('2026-12-01T10:00:00Z'));
      const files: Record<string, string> = {
        ...Object.fromEntries(Object.entries(demo).filter(([p]) => p.endsWith('.drawio')).map(([p, x]) => [p, x as string])),
        ...northlightFiles(),
      };
      const chosen = Object.keys(files).filter((p) => !ONLY || p.includes(ONLY));
      await page.evaluate(async (all) => {
        const v = window.__tessera!.vault;
        for (const [p, t] of Object.entries(all)) {
          const parts = p.split('/');
          for (let i = 1; i < parts.length; i++) {
            const dir = parts.slice(0, i).join('/');
            if (!v.exists(dir)) await v.createFolder(dir).catch(() => {});
          }
          await v.create(p, t);
        }
      }, Object.fromEntries(chosen.map((p) => [p, files[p]])));
      await closeOverlays(page);
      const zooms: Record<string, string> = {};
      for (const p of chosen) {
        const slug = p.replace(/\.drawio$/, '').replace(/^Diagrams\//, 'demo-').replace(/^Northlight\//, 'northlight-').replace(/\W+/g, '-').toLowerCase();
        zooms[slug] = await openDiagram(page, p);
        await page.mouse.move(700, 880);
        await page.waitForTimeout(150);
        await page.screenshot({ path: join(OUT, `${name}-${scheme}-${slug}.png`) });
        // Later pages, each fitted on its own.
        const tabs = page.locator('.dg-pages:visible .dg-page');
        for (let i = 1; i < (await tabs.count()); i++) {
          await tabs.nth(i).click();
          await page.waitForTimeout(400);
          await page.locator('.dg-zoom:visible button[aria-label="Zoom to fit"]').click();
          await page.waitForTimeout(500);
          zooms[`${slug}-p${i + 1}`] = (await page.locator('.dg-zoom-label:visible').textContent())?.trim() ?? '';
          await page.mouse.move(700, 880);
          await page.waitForTimeout(150);
          await page.screenshot({ path: join(OUT, `${name}-${scheme}-${slug}-p${i + 1}.png`) });
        }
      }
      writeFileSync(join(OUT, `zoom-${name}-${scheme}.json`), JSON.stringify(zooms, null, 2));
    });
  }
}
