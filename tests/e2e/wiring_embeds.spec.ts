import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

const BASE = 'Projects/Projects.base';

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

async function seed(page: Page, files: Record<string, string>): Promise<void> {
  await page.evaluate(async (f) => {
    const app = window.__tessera!;
    for (const [p, t] of Object.entries(f)) if (!app.vault.exists(p)) await app.vault.create(p, t);
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  }, files);
}

async function open(page: Page, path: string, mode?: 'live' | 'reading' | 'source'): Promise<void> {
  await page.evaluate(([p, m]) => window.__tessera!.workspace.openFile(p as string, { state: m ? { mode: m } : undefined }), [path, mode ?? null] as const);
}

function storedType(page: Page): Promise<string | null> {
  return page.evaluate(async () => {
    const fs = window.__tessera!.fs;
    if (!(await fs.stat('.tessera/types.json'))) return null;
    // The browser file system does not write atomically, so a read can land mid-write; the poll retries.
    try {
      return JSON.parse(await fs.readText('.tessera/types.json')).types?.wiringscore ?? null;
    } catch {
      return null;
    }
  });
}

const EMBEDS = `# Embeds

First paragraph keeps the cursor away from the embeds.

![[Projects.base]]

![[Projects.base#Open work]]

![[Tessera map.canvas]]

The end.
`;

test.describe('wiring: embeds and backlinks in document', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  for (const mode of ['reading', 'live'] as const) {
    test(`base and canvas embeds render in ${mode} view`, async ({ app: page }) => {
      await boot(page);
      await seed(page, { 'Wiring/Embeds.md': EMBEDS });
      await open(page, 'Wiring/Embeds.md', mode);
      const scope = page.locator(mode === 'reading' ? '.md-reading-scroll' : '.cm-content').first();
      const bases = scope.locator('.md-embed-base');
      await expect(bases).toHaveCount(2, { timeout: 15_000 });

      // The first embed shows the base's default view, a table.
      await expect(bases.nth(0).locator('.db-scroll[role=grid]')).toBeVisible({ timeout: 15_000 });
      await expect(bases.nth(0).locator('.db-tbody .db-tr').first()).toBeVisible();

      // `#Open work` selects the list view and hides the others.
      await expect(bases.nth(1).locator('.db-list-row, .db-card, .db-lane').first()).toBeVisible({ timeout: 15_000 });
      await expect(bases.nth(1).locator('.db-scroll[role=grid]')).toHaveCount(0);

      const canvas = scope.locator('.md-embed-canvas .cv-embed');
      await expect(canvas.locator('.cv-embed-node').first()).toBeVisible({ timeout: 15_000 });
      expect(await canvas.locator('.cv-embed-node').count()).toBeGreaterThan(3);
      await expect(canvas.locator('.cv-embed-edge').first()).toBeAttached();
      const box = await canvas.boundingBox();
      expect(box!.height).toBeGreaterThan(60);
      expect(box!.height).toBeLessThanOrEqual(401);
      await canvas.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `test-results/wiring/embeds-${mode}.png` });
    });
  }

  test('a canvas card for a .base file renders the base', async ({ app: page }) => {
    await boot(page);
    const board = JSON.stringify({ nodes: [{ id: 'b1', type: 'file', file: BASE, x: 0, y: 0, width: 640, height: 360 }], edges: [] });
    await seed(page, { 'Wiring/Board.canvas': board });
    await open(page, 'Wiring/Board.canvas');
    const card = page.locator('.cv-node[data-node-id="b1"]');
    await expect(card.locator('.cv-base .bs-root')).toBeAttached({ timeout: 15_000 });
    await expect(card.locator('.db-scroll[role=grid]')).toBeAttached({ timeout: 15_000 });
    await expect(card.locator('.cv-other')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/wiring/canvas-base-card.png' });
  });

  test('backlinks in document follow the setting live', async ({ app: page }) => {
    await boot(page);
    await seed(page, {
      'Wiring/Target.md': '# Target\n\nBody text.\n',
      'Wiring/Source.md': '# Source\n\nPoints at [[Target]].\n',
    });
    await open(page, 'Wiring/Target.md', 'reading');
    await expect(page.locator('.md-reading-scroll .md-rendered')).toContainText('Body text', { timeout: 10_000 });
    await expect(page.locator('.bl-in-doc')).toHaveCount(0);

    await page.evaluate(() => window.__tessera!.settings.set('editor', 'backlinksInDocument', true));
    const reading = page.locator('.md-reading-scroll .md-backlinks-in-doc .bl-in-doc');
    await expect(reading).toBeVisible({ timeout: 10_000 });
    await expect(reading).toContainText('Source');

    await open(page, 'Wiring/Target.md', 'live');
    const live = page.locator('.cm-content .lp-backlinks .bl-in-doc');
    await expect(live).toBeVisible({ timeout: 10_000 });
    await expect(live).toContainText('Source');

    await page.evaluate(() => window.__tessera!.settings.set('editor', 'backlinksInDocument', false));
    await expect(page.locator('.bl-in-doc')).toHaveCount(0);
  });

  test('a property type change round-trips between the widget and the pane', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Wiring/Typed.md': '---\nwiringscore: 5\n---\n# Typed\n\nBody.\n' });
    await open(page, 'Wiring/Typed.md', 'live');
    await page.evaluate(() => window.__tessera!.workspace.revealPane('file-properties'));

    const row = page.locator('.cm-content .pp-row', { has: page.locator('[aria-label="Property type for wiringscore"]') });
    await expect(row.locator('input[type=number]')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: 'Type of wiringscore: Number' })).toBeVisible();

    // Widget to pane and file.
    await row.getByRole('button', { name: 'Property type for wiringscore' }).click();
    await page.locator('.menu-item', { hasText: 'Property type' }).hover();
    await page.locator('.menu-item', { hasText: /^Text$/ }).click();
    await expect(page.getByRole('button', { name: 'Type of wiringscore: Text' })).toBeVisible({ timeout: 5_000 });
    await expect
      .poll(() => storedType(page))
      .toBe('text');
    await expect(row.locator('input[type=number]')).toHaveCount(0);

    // Pane to widget.
    await page.getByRole('button', { name: 'Type of wiringscore: Text' }).click();
    await page.locator('.menu-item', { hasText: /^Checkbox$/ }).click();
    await expect(row.locator('input.pp-checkbox')).toBeVisible({ timeout: 5_000 });
    await expect
      .poll(() => storedType(page))
      .toBe('checkbox');
  });
});
