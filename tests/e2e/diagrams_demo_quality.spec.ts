import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { checkedSvgFile } from '../../src/features/diagrams/printDocument';
import type { ExportOptions } from '../../src/features/diagrams/protocol';
import { demoVaultFiles } from '../../src/platform/demoVault';
import { boot, expect, seed, test } from './panes_harness';

/*
 * The twelve demo diagrams (demo vault and Northlight) open in the editor without errors, fit
 * readably in a 1440 x 900 window and export each page to an SVG file that passes the strict file
 * check. Their structure is checked in tests/unit/demo_diagrams_quality.test.ts.
 */
test.use({ viewport: { width: 1440, height: 900 } });

function diagrams(): Record<string, string> {
  const demo = demoVaultFiles(new Date('2026-12-01T10:00:00Z'));
  const out: Record<string, string> = Object.fromEntries(Object.entries(demo).filter(([p]) => p.endsWith('.drawio')).map(([p, x]) => [p, x as string]));
  const root = join(process.cwd(), 'scripts/northlight_diagrams');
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

test.describe('demo diagrams', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('each opens without errors, fits readably and exports a checked SVG', async ({ app: page }) => {
    test.setTimeout(180_000);
    const files = diagrams();
    expect(Object.keys(files)).toHaveLength(12);
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (err) => errors.push(err.message));
    await boot(page);
    await seed(page, files);
    for (const path of Object.keys(files)) {
      await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
      await expect(page.locator('.dg-stage:visible')).toHaveCount(1, { timeout: 30_000 });
      const res = await page.evaluate(async (opts) => {
        type Stage = HTMLElement & { dgSession: { loaded(): boolean; engine: { call(m: string, ...a: unknown[]): Promise<unknown> } } };
        const st = [...document.querySelectorAll<HTMLElement>('.dg-stage')].find((el) => el.offsetParent) as Stage;
        for (let i = 0; i < 100 && !st.dgSession.loaded(); i++) await new Promise((r) => setTimeout(r, 100));
        const { list } = (await st.dgSession.engine.call('pages')) as { list: unknown[] };
        const svgs = (await st.dgSession.engine.call('exportPages', opts)) as string[];
        return { pages: list.length, svgs };
      }, { format: 'svg', border: 12, embed: true, theme: 'light' } satisfies ExportOptions);
      expect(res.svgs.length, path).toBe(res.pages);
      for (const svg of res.svgs) {
        expect(() => checkedSvgFile(svg), path).not.toThrow();
        expect(svg.length, path).toBeGreaterThan(2000);
      }
      const zoom = parseInt(await page.locator('.dg-zoom-label:visible').textContent() ?? '0', 10);
      expect(zoom, `${path} fitted zoom`).toBeGreaterThanOrEqual(75);
    }
    expect(errors).toEqual([]);
  });
});
