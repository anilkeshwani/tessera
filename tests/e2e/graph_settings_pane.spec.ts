import { mkdir } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { boot, expect, NOTES, seed, test } from './panes_harness';

// Runs against the built app (TESSERA_DIST). Screenshots go to GRAPH_SHOTS_DIR when set.
const SHOTS = process.env.GRAPH_SHOTS_DIR;

const MORE: Record<string, string> = {
  'Hub.md': '# Hub\n\n[[Atlas]] [[Paris]] [[Ideas]] [[Journal/2024-01-05]]\n',
  'Notes/One.md': '# One\n\n[[Hub]] [[Atlas]]\n',
  'Notes/Two.md': '# Two\n\n[[Hub]] [[Paris]]\n',
};

const sidebarOpen = (page: Page) => page.evaluate(() => window.__tessera!.workspace.sidebarOpen('right'));
// The right sidebar's strip; graph-settings may sit in its "More panes" menu when another pane is active.
const activePane = (page: Page) => page.getByRole('complementary', { name: 'Right sidebar' }).locator('.ws-pane-tabs [aria-selected=true]').getAttribute('data-pane');
const graphHost = (page: Page) => page.locator('.gr-view:not(.is-compact)').first();

async function prepare(page: Page): Promise<void> {
  await boot(page);
  await seed(page, { ...NOTES, ...MORE });
}

async function ready(page: Page): Promise<void> {
  await expect(page.locator('.gr-status').first()).toContainText('nodes', { timeout: 15_000 });
}

test.describe('graph settings pane (desktop)', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop layout');

  test('opens once, then follows the user', async ({ app: page }) => {
    await prepare(page);
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', false));
    expect(await sidebarOpen(page)).toBe(false);

    const leaf = await page.evaluate(() => window.__tessera!.workspace.openView('graph').id);
    await ready(page);
    expect(await sidebarOpen(page)).toBe(true);
    expect(await activePane(page)).toBe('graph-settings');
    await expect(page.locator('.gs-target')).toHaveText('Graph view');

    // The user collapses the sidebar and reopens the graph: it stays collapsed.
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', false));
    await page.evaluate((id) => window.__tessera!.workspace.leaves().find((l) => l.id === id)!.close(), leaf);
    await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
    await ready(page);
    expect(await sidebarOpen(page)).toBe(false);

    // Another pane chosen by the user is kept as well.
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', true));
    await page.locator('.ws-pane-tabs [data-pane="backlinks"]').click();
    await page.evaluate(() => window.__tessera!.workspace.leaves().forEach((l) => l.viewState().type === 'graph' && l.close()));
    await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
    await ready(page);
    expect(await activePane(page)).toBe('backlinks');

    // The settings button on the canvas brings the pane back.
    await graphHost(page).hover();
    await page.locator('.gr-view:not(.is-compact) .gr-corner-btn[aria-label="Graph settings"]').click();
    expect(await activePane(page)).toBe('graph-settings');
    await expect(page.locator('.gr-panel, .gr-panel-fab')).toHaveCount(0);
  });

  test('shows an empty state and opens the graph from it', async ({ app: page }) => {
    await prepare(page);
    await page.evaluate(() => window.__tessera!.workspace.revealPane('graph-settings'));
    await expect(page.locator('.gs-pane .ps-empty-title')).toHaveText('No graph open');
    await page.locator('.gs-pane .btn-primary', { hasText: 'Open graph view' }).click();
    await ready(page);
    await expect(page.locator('.gs-target')).toHaveText('Graph view');
    await expect(page.locator('.gs-pane .ps-empty')).toHaveCount(0);
  });

  test('edits the active graph tab and switches with it', async ({ app: page }) => {
    await prepare(page);
    await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
    await ready(page);
    const globalLeaf = await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.id);
    await page.evaluate(() => window.__tessera!.workspace.openView('localgraph', { target: 'tab', state: { center: 'Atlas.md' } }));
    await expect(page.locator('.gs-target')).toHaveText('Local graph of Atlas');
    await expect(page.locator('.gs-pane [data-section="local"]')).toHaveCount(1);

    // Local tab: depth lives in the pane and applies to this tab only.
    await page.evaluate(() => window.__tessera!.workspace.setActiveLeaf(window.__tessera!.workspace.leaves().find((l) => l.viewState().type === 'graph')!));
    await expect(page.locator('.gs-target')).toHaveText('Graph view');
    await expect(page.locator('.gs-pane [data-section="local"]')).toHaveCount(0);
    expect(globalLeaf).toBeTruthy();

    // A filter takes effect on the visible graph.
    const status = page.locator('.gr-view:not(.is-compact):visible .gr-status');
    const before = Number((await status.textContent())!.match(/^\d+/)![0]);
    await page.locator('.gs-pane .ps-filter-input').fill('Paris');
    await expect.poll(async () => Number((await status.textContent())!.match(/^\d+/)![0])).toBeLessThan(before);

    // A toggle persists in the global scope and leaves the local scope alone.
    await page.locator('.gs-pane .gs-row', { hasText: 'Tags' }).locator('button').click();
    await expect.poll(() => page.evaluate(() => (window.__tessera!.settings.store.data as any).graph?.global?.showTags)).toBe(true);
    expect(await page.evaluate(() => (window.__tessera!.settings.store.data as any).graph?.local?.showTags)).not.toBe(true);

    // Sections remember their state.
    await page.locator('.gs-pane .ps-section-toggle', { hasText: 'Display' }).click();
    await expect(page.locator('.gs-pane [data-section="display"] .gs-body')).toHaveCount(0);
    await page.locator('.gs-pane .ps-section-toggle', { hasText: 'Display' }).click();
    await expect(page.locator('.gs-pane [data-section="display"] .gs-body')).toHaveCount(1);
  });

  test('graph colors follow the theme', async ({ app: page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await prepare(page);
    await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
    await ready(page);
    if (SHOTS) await mkdir(SHOTS, { recursive: true });

    const read = () =>
      page.evaluate(() => {
        const host = document.querySelector('.gr-view:not(.is-compact)') as HTMLElement & { __graph: { currentTheme: Record<string, number[]> } };
        const t = host.__graph.currentTheme;
        const cs = getComputedStyle(host);
        const px = (v: string) => {
          const c = document.createElement('canvas').getContext('2d')!;
          c.fillStyle = '#000';
          c.fillStyle = v;
          const d = (c.fillRect(0, 0, 1, 1), c.getImageData(0, 0, 1, 1).data);
          return [d[0], d[1], d[2]];
        };
        const rgb = (a: number[]) => a.slice(0, 3).map((x) => Math.round(x * 255));
        return {
          node: rgb(t.note), nodeToken: px(cs.getPropertyValue('--text-muted')),
          text: rgb(t.text), textToken: px(cs.getPropertyValue('--text-normal')),
          accent: rgb(t.accent), accentToken: px(cs.getPropertyValue('--accent')),
          bg: rgb(t.bg), bgToken: px(cs.getPropertyValue('--bg-primary')),
        };
      });

    const seen: string[] = [];
    for (const [name, scheme, file] of [['builtin:flexoki', 'light', 'flexoki-light'], ['builtin:github', 'dark', 'github-dark'], ['builtin:border', 'light', 'border-light']] as const) {
      await page.evaluate(([n, s]) => {
        window.__tessera!.settings.set('appearance', 'theme', s as 'light');
        window.__tessera!.settings.set('appearance', 'themeName', n);
      }, [name, scheme]);
      await expect(async () => {
        const c = await read();
        expect(c.node).toEqual(c.nodeToken);
        expect(c.text).toEqual(c.textToken);
        expect(c.accent).toEqual(c.accentToken);
      }).toPass({ timeout: 8000 });
      const c = await read();
      seen.push(JSON.stringify(c.node) + JSON.stringify(c.text));
      if (scheme === 'light') expect(c.bg[0] + c.bg[1] + c.bg[2]).toBeGreaterThan(600);
      else expect(c.bg[0] + c.bg[1] + c.bg[2]).toBeLessThan(200);
      await page.waitForTimeout(400);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-pane-${file}.png` });
    }
    expect(new Set(seen).size).toBe(3);
  });
});

test.describe('graph settings pane (phone)', () => {
  test.skip(({ isMobile }) => !isMobile, 'mobile only');

  test('the corner button opens the settings in the right drawer', async ({ app: page }) => {
    await prepare(page);
    await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
    await ready(page);
    await expect(page.locator('.mb-drawer.is-right.is-open')).toHaveCount(0);
    const btn = page.locator('.gr-view:not(.is-compact) .gr-corner-btn[aria-label="Graph settings"]');
    expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(40);
    await btn.click();
    await expect(page.locator('.mb-drawer.is-right.is-open .gs-pane .gs-target')).toHaveText('Graph view');
    const row = await page.locator('.mb-drawer.is-right .gs-row').first().boundingBox();
    expect(row!.height).toBeGreaterThanOrEqual(40);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/graph-pane-mobile.png` });
  });
});
