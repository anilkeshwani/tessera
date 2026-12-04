import { mkdir } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed, setTheme, test } from './panes_harness';

// Screenshots go to TYPED_LINKS_SHOTS_DIR when set.
const SHOTS = process.env.TYPED_LINKS_SHOTS_DIR;

const NOTES: Record<string, string> = {
  'Claim.md': '# Claim\n\nThe sky is blue.\n',
  'Evidence.md': '# Evidence\n\nsupports:: [[Claim]], [[Sources]]\n\nAlso see [[Plain]].\n',
  'Critique.md': '# Critique\n\n- refutes:: [[Claim]]\n- A note on (supports:: [[Sources]]).\n',
  'Sources.md': '---\npart of: "[[Claim]]"\n---\n# Sources\n',
  'Plain.md': '# Plain\n\nMentions [[Claim]] without a type.\n',
};

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await mkdir(SHOTS, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

async function open(page: Page, path: string): Promise<void> {
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
}

test.describe('typed links', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('backlinks show type chips and filter by type', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await open(page, 'Claim.md');
    await reveal(page, 'backlinks');
    const pane = page.locator('.bl').first();
    await expect(pane.locator('.bl-file')).toHaveCount(4, { timeout: 10_000 });
    await expect(pane.locator('.bl-ref .ps-type-chip[data-link-type="supports"]')).toBeVisible();
    await expect(pane.locator('.bl-ref .ps-type-chip[data-link-type="refutes"]')).toBeVisible();
    await expect(pane.locator('.bl-ref .ps-type-chip[data-link-type="part of"]')).toBeVisible();
    // The untyped link from Plain has no chip.
    await expect(pane.locator('.bl-ref .ps-type-chip')).toHaveCount(3);
    await shot(page, 'backlinks_light');
    await setTheme(page, 'dark');
    await shot(page, 'backlinks_dark');
    await setTheme(page, 'light');

    await pane.locator('.ps-type-option[data-link-type="refutes"]').click();
    await expect(pane.locator('.bl-file')).toHaveCount(1);
    await expect(pane.locator('.bl-file')).toContainText('Critique');
    await pane.locator('.ps-type-option', { hasText: 'All' }).click();
    await expect(pane.locator('.bl-file')).toHaveCount(4);
  });

  test('outgoing links show type chips and filter by type', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await open(page, 'Evidence.md');
    await reveal(page, 'outgoing-links');
    const pane = page.locator('.og').first();
    const rows = pane.locator('.og-list').first().locator('.og-row');
    await expect(rows).toHaveCount(3, { timeout: 10_000 });
    await expect(rows.filter({ hasText: 'Claim' }).locator('.ps-type-chip')).toHaveText('supports');
    await expect(rows.filter({ hasText: 'Plain' }).locator('.ps-type-chip')).toHaveCount(0);
    await pane.locator('.ps-type-option[data-link-type="supports"]').click();
    await expect(rows).toHaveCount(2);
    await shot(page, 'outgoing_light');
  });

  test('live preview labels the field key and keeps it as text', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await open(page, 'Evidence.md');
    const label = page.locator('.cm-content .cm-link-type').first();
    await expect(label).toHaveText('supports::', { timeout: 10_000 });
    await expect(page.locator('.cm-content')).toContainText('supports::');
  });

  test('graph colors typed links, lists them in the legend and hides a type', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
    await expect(page.locator('.gr-status').first()).toContainText('nodes', { timeout: 15_000 });
    await page.evaluate(() => window.__tessera!.workspace.revealPane('graph-settings'));
    const legend = page.locator('[data-testid="graph-link-types"]');
    // The demo vault adds its own link properties (related, see_also) to the three types seeded here.
    for (const t of ['part of', 'refutes', 'supports']) await expect(legend.locator(`.gs-legend-row[data-type="${t}"]`)).toBeVisible({ timeout: 10_000 });
    await expect(legend.locator('.gs-legend-row[data-type="supports"] .gs-legend-count')).toHaveText('3');
    await shot(page, 'graph_legend_light');
    await setTheme(page, 'dark');
    await shot(page, 'graph_legend_dark');
    await setTheme(page, 'light');

    const palette = () =>
      page.evaluate(() => {
        const c = (document.querySelector('.gr-view:not(.is-compact)') as unknown as { __graph: Record<string, unknown> }).__graph;
        const names = (c.model as { typeNames: string[] }).typeNames;
        const p = c.palette as Float32Array;
        const mine = ['part of', 'refutes', 'supports'];
        return Object.fromEntries(names.map((n, i) => [n, p[(i + 1) * 4 + 3]]).filter(([n]) => mine.includes(n as string)));
      });
    expect(await palette()).toEqual({ 'part of': 1, refutes: 1, supports: 1 });
    const status = await page.locator('.gr-status').first().textContent();
    const toggle = legend.locator('.gs-legend-row[data-type="supports"] [role="switch"]');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect.poll(palette).toEqual({ 'part of': 1, refutes: 1, supports: 0 });
    // Hiding a type keeps the nodes and links in the model; only drawing changes.
    await page.waitForTimeout(300);
    expect(await page.locator('.gr-status').first().textContent()).toBe(status);
    await toggle.click();
    await expect.poll(palette).toEqual({ 'part of': 1, refutes: 1, supports: 1 });
  });

  test('the WebGL renderer compiles its typed link shaders', async ({ app: page }) => {
    await boot(page);
    await seed(page, NOTES);
    await page.evaluate(() => localStorage.setItem('tessera:graph-renderer', 'webgl'));
    await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
    await expect(page.locator('.gr-status').first()).toContainText('nodes', { timeout: 15_000 });
    await expect(page.locator('.gr-view:not(.is-compact) .gr-stage')).toHaveAttribute('data-renderer', 'webgl2');
    const glError = () =>
      page.evaluate(() => {
        const c = (document.querySelector('.gr-view:not(.is-compact)') as unknown as { __graph: { renderer: { gl: WebGL2RenderingContext } } }).__graph;
        return c.renderer.gl.getError();
      });
    await page.waitForFunction(() => (document.querySelector('.gr-view:not(.is-compact)') as unknown as { __graph: { getStats(): { settled: boolean } } }).__graph.getStats().settled, null, { timeout: 30_000 });
    expect(await glError()).toBe(0);
    await page.evaluate(() => window.__tessera!.workspace.revealPane('graph-settings'));
    await shot(page, 'graph_webgl_all');
    await page.locator('[data-testid="graph-link-types"] .gs-legend-row[data-type="related"] [role="switch"]').click();
    await page.waitForTimeout(300);
    await shot(page, 'graph_webgl_related_hidden');
    expect(await glError()).toBe(0);
    await page.evaluate(() => localStorage.removeItem('tessera:graph-renderer'));
  });
});
