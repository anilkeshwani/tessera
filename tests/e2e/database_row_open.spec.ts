import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, seed, seedProjects, setTheme } from './databases_helpers';

// Every way a database row opens, the side peek's controls and how the peek shares the window with
// the right sidebar. Set DB_PEEK_SHOTS to a folder to also save screenshots of the peek in each theme.

const rows = (page: Page) => page.locator('.db-tbody .db-tr:not(.db-group-tr)');
const row = (page: Page, name: string) => rows(page).filter({ hasText: name });
const peek = (page: Page) => page.locator('.db-peek');
const contextFile = (page: Page) => page.evaluate(() => window.__tessera!.workspace.contextFile());
const activeFile = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeFile());
const SHOTS = process.env.DB_PEEK_SHOTS;

const LINKER = 'Notes/Garden log.md';

async function setup(page: Page, width = 1440, height = 900) {
  test.skip(test.info().project.name === 'mobile', 'desktop layout');
  await page.setViewportSize({ width, height });
  await boot(page);
  await seedProjects(page);
  // A note that links to one project, so the backlinks pane has something to show for it.
  await seed(page, { [LINKER]: '# Garden log\n\nWatered the [[Rooftop garden]] beds.\n' });
  await openFile(page, 'Tracker/Tracker.base');
  await expect(rows(page)).toHaveCount(7, { timeout: 20_000 });
}

async function rightSidebar(page: Page, open: boolean) {
  await page.evaluate((o) => {
    const ws = window.__tessera!.workspace;
    ws.toggleSidebar('right', o);
    if (o) ws.revealPane('backlinks');
  }, open);
  await page.waitForTimeout(250);
}

type Box = { x: number; y: number; width: number; height: number };
const box = async (page: Page, selector: string): Promise<Box> => {
  const b = await page.locator(selector).first().boundingBox();
  if (!b) throw new Error(`no box for ${selector}`);
  return b;
};

/**
 * Controls whose rectangle overlaps an element that macOS Electron treats as a window drag region.
 * Chromium in Playwright ignores drag regions, so a plain click cannot catch this; the geometry can.
 */
async function controlsOnDragRegions(page: Page, selector: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const drags = [...document.querySelectorAll<HTMLElement>('body *')].filter(
      (e) => (getComputedStyle(e) as unknown as Record<string, string>).webkitAppRegion === 'drag' || getComputedStyle(e).getPropertyValue('-webkit-app-region') === 'drag',
    );
    const hit: string[] = [];
    for (const c of document.querySelectorAll<HTMLElement>(sel)) {
      const r = c.getBoundingClientRect();
      if (!r.width) continue;
      // An element that itself opts out of dragging carves its rectangle out of any region below it.
      const optedOut = (() => {
        for (let e: HTMLElement | null = c; e; e = e.parentElement) {
          if (getComputedStyle(e).getPropertyValue('-webkit-app-region') === 'no-drag') return true;
        }
        return false;
      })();
      if (optedOut) continue;
      for (const d of drags) {
        const b = d.getBoundingClientRect();
        if (r.left < b.right && r.right > b.left && r.top < b.bottom && r.bottom > b.top) {
          hit.push(`${c.getAttribute('aria-label') ?? c.textContent} over ${d.className}`);
          break;
        }
      }
    }
    return hit;
  }, selector);
}

/** Height of the clickable area around a control's center, probed with elementFromPoint. */
async function hitHeight(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    const el = document.querySelector<HTMLElement>(sel)!;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    let up = 0;
    let down = 0;
    while (el.contains(document.elementFromPoint(x, cy - up - 1))) up++;
    while (el.contains(document.elementFromPoint(x, cy + down + 1))) down++;
    return up + down + 1;
  }, selector);
}

test.describe('database row open actions', () => {
  test('the row Peek button, name click, Shift-Enter and the context menu open the side peek', async ({ app: page }) => {
    await setup(page);
    const r = row(page, 'Library kiosk');
    await r.hover();
    const btn = r.locator('.db-open-btn');
    await expect(btn).toBeVisible();
    await expect(btn).toHaveText('Peek');
    expect(await hitHeight(page, '.db-tr[data-path="Tracker/Library kiosk.md"] .db-open-btn')).toBeGreaterThanOrEqual(28);
    await btn.click();
    await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Library kiosk.md');
    await expect(r).toHaveClass(/is-peeked/);

    // Another row swaps the peek in place instead of stacking a second one.
    await row(page, 'Mural').locator('.bs-filename').click();
    await expect(peek(page)).toHaveCount(1);
    await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Mural.md');
    await expect(r).not.toHaveClass(/is-peeked/);

    // Escape closes the peek and gives focus back to the table.
    await page.keyboard.press('Escape');
    await expect(peek(page)).toHaveCount(0);
    await expect(page.locator('.db-scroll')).toBeFocused();

    // Shift-Enter on a focused cell peeks; Cmd or Ctrl-Enter opens a tab, as in the file explorer.
    await row(page, 'Seed swap').locator('.db-td[data-col="impact"]').click();
    await page.keyboard.press('Shift+Enter');
    await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Seed swap.md');
    await page.keyboard.press('Escape');
    await expect(peek(page)).toHaveCount(0);

    // The context menu lists every way to open the row.
    await row(page, 'Newsletter').locator('.db-td[data-col="status"]').click({ button: 'right' });
    const menu = page.locator('.menu');
    await expect(menu.locator('.menu-item')).toHaveText([/Open in side peek/, /Open as page/, /Open in new tab/, /Open to the right/]);
    await menu.locator('.menu-item', { hasText: 'Open in side peek' }).click();
    await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Newsletter.md');
  });

  test('the peek bar opens as page, in a new tab and closes, with labeled 28 px controls', async ({ app: page }) => {
    await setup(page);
    await row(page, 'Rooftop garden').locator('.bs-filename').click();
    const bar = page.locator('.db-peek-bar');
    for (const name of ['Open as page', 'Open in new tab', 'Close side peek']) {
      const b = bar.getByRole('button', { name, exact: true });
      await expect(b).toBeVisible();
      const bb = (await b.boundingBox())!;
      expect(Math.min(bb.width, bb.height), name).toBeGreaterThanOrEqual(28);
    }
    await expect(bar.getByRole('button', { name: 'Open as page' })).toContainText('Open as page');

    // Tooltips name the action and its shortcut.
    await bar.getByRole('button', { name: 'Close side peek' }).hover();
    await expect(page.locator('.tooltip')).toHaveText('Close side peek (Esc)');

    // Open as page replaces the database in this tab; Back returns to it.
    await bar.getByRole('button', { name: 'Open as page' }).click();
    await expect.poll(() => activeFile(page)).toBe('Tracker/Rooftop garden.md');
    await expect(peek(page)).toHaveCount(0);
    await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.goBack());
    await expect(rows(page)).toHaveCount(7);
    await expect(peek(page)).toHaveCount(0);

    // Open in new tab keeps the database and its peek.
    await row(page, 'Newsletter').locator('.bs-filename').click();
    const tabs = () => page.evaluate(() => window.__tessera!.workspace.leaves().length);
    const before = await tabs();
    await bar.getByRole('button', { name: 'Open in new tab' }).click();
    await expect.poll(tabs).toBe(before + 1);
    await expect.poll(() => activeFile(page)).toBe('Tracker/Newsletter.md');
    await page.evaluate(() => {
      const ws = window.__tessera!.workspace;
      ws.setActiveLeaf(ws.leaves().find((l) => l.viewState().file === 'Tracker/Tracker.base')!);
    });
    await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Newsletter.md');

    await row(page, 'Mural').locator('.bs-filename').click();
    await page.locator('.db-peek-bar').getByRole('button', { name: 'Close side peek' }).click();
    await expect(peek(page)).toHaveCount(0);
  });

  test('no row or peek control sits on a macOS window drag region', async ({ app: page }) => {
    await setup(page);
    await page.evaluate(() => document.body.classList.add('is-electron-mac'));
    for (const [w, h] of [[1440, 900], [1100, 700], [900, 600]] as const) {
      await page.setViewportSize({ width: w, height: h });
      for (const open of [true, false]) {
        await rightSidebar(page, open);
        await row(page, 'Rooftop garden').hover();
        expect(await controlsOnDragRegions(page, '.db-open-btn'), `${w} rows`).toEqual([]);
        await row(page, 'Rooftop garden').locator('.bs-filename').click();
        await expect(peek(page)).toBeVisible();
        expect(await controlsOnDragRegions(page, '.db-peek-bar button'), `${w} sidebar ${open}`).toEqual([]);
        await page.keyboard.press('Escape');
        await expect(peek(page)).toHaveCount(0);
      }
    }
  });

  test('the peek docks inside the database tab and the right sidebar follows the peeked note', async ({ app: page }) => {
    await setup(page);
    await rightSidebar(page, true);
    await row(page, 'Rooftop garden').locator('.bs-filename').click();
    await expect(peek(page)).toBeVisible();

    // The peek stays inside the tab: never over the right sidebar or the tab strip.
    const p = await box(page, '.db-peek');
    const leaf = await box(page, '.ws-leaf-content');
    const side = await box(page, '.ws-sidebar.is-right');
    expect(p.x + p.width).toBeLessThanOrEqual(side.x + 1);
    expect(p.y).toBeGreaterThanOrEqual(leaf.y - 1);
    expect(p.x).toBeGreaterThanOrEqual(leaf.x - 1);
    // At 1440 px the table keeps a usable width beside the peek.
    expect((await box(page, '.db-frame > .db-root')).width).toBeGreaterThanOrEqual(360);

    // The sidebar describes the peeked note, then the database again once the peek closes.
    await expect.poll(() => contextFile(page)).toBe('Tracker/Rooftop garden.md');
    expect(await activeFile(page)).toBe('Tracker/Tracker.base');
    await expect(page.locator('.ws-sidebar.is-right')).toContainText('Garden log');

    // Clicking in the sidebar does not close the peek it describes.
    await page.locator('.ws-sidebar.is-right input').first().click();
    await expect(peek(page)).toBeVisible();

    // Switching tabs keeps the peek with its tab.
    await page.evaluate((p) => window.__tessera!.workspace.openFile(p, { target: 'tab' }), LINKER);
    await expect.poll(() => contextFile(page)).toBe(LINKER);
    await page.evaluate(() => {
      const ws = window.__tessera!.workspace;
      ws.setActiveLeaf(ws.leaves().find((l) => l.viewState().file === 'Tracker/Tracker.base')!);
    });
    await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Rooftop garden.md');
    await expect.poll(() => contextFile(page)).toBe('Tracker/Rooftop garden.md');

    await page.locator('.db-peek-bar').getByRole('button', { name: 'Close side peek' }).click();
    await expect.poll(() => contextFile(page)).toBe('Tracker/Tracker.base');

    // Opening and closing many times leaves no stale peek behind.
    for (const name of ['Mural', 'Newsletter', 'Seed swap', 'Mural', 'Tool library']) {
      await row(page, name).locator('.bs-filename').click();
      await expect(peek(page)).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(peek(page)).toHaveCount(0);
    }
    await expect(page.locator('.db-frame.has-peek')).toHaveCount(0);
  });

  for (const [w, h] of [[1100, 700], [900, 600]] as const) {
    test(`at ${w}x${h} the peek fills the database tab instead of squeezing it`, async ({ app: page }) => {
      await setup(page, w, h);
      for (const open of [true, false]) {
        await rightSidebar(page, open);
        await row(page, 'Rooftop garden').locator('.bs-filename').click();
        const p = await box(page, '.db-peek');
        const frame = await box(page, '.db-frame');
        if (frame.width < 720) expect(Math.abs(p.width - frame.width), `sidebar ${open}`).toBeLessThanOrEqual(1);
        else expect((await box(page, '.db-frame > .db-root')).width).toBeGreaterThanOrEqual(360);
        // Never under the right sidebar.
        if (open) expect(p.x + p.width).toBeLessThanOrEqual((await box(page, '.ws-sidebar.is-right')).x + 1);
        await expect(page.locator('.db-peek-bar').getByRole('button', { name: 'Open as page' })).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(peek(page)).toHaveCount(0);
      }
    });
  }

  test('board, gallery and list open the side peek on click and from the context menu', async ({ app: page }) => {
    await setup(page);
    const tab = (name: string) => page.locator('.db-tab', { hasText: name }).click();
    for (const [view, sel] of [['Board', '.db-card'], ['Gallery', '.db-card'], ['List', '.db-list-row']] as const) {
      await tab(view);
      const item = page.locator(sel, { hasText: 'Library kiosk' }).first();
      await item.click();
      await expect(peek(page), view).toHaveAttribute('data-path', 'Tracker/Library kiosk.md');
      await expect(item).toHaveClass(/is-peeked/);
      await page.keyboard.press('Escape');
      await expect(peek(page)).toHaveCount(0);
      await item.click({ button: 'right' });
      await page.locator('.menu .menu-item', { hasText: 'Open in side peek' }).click();
      await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Library kiosk.md');
      await page.keyboard.press('Escape');
    }
  });

  test('an embedded database peeks over its note and the sidebar follows the peeked row', async ({ app: page }) => {
    await setup(page);
    await seed(page, { 'Notes/Review.md': '# Weekly review\n\n![[Tracker.base]]\n' });
    await openFile(page, 'Notes/Review.md');
    await rightSidebar(page, true);
    const embedRow = page.locator('.db-root.is-embed .db-tr', { hasText: 'Rooftop garden' });
    await expect(embedRow).toHaveCount(1, { timeout: 20_000 });
    await embedRow.locator('.bs-filename').click();
    await expect(peek(page)).toHaveClass(/is-overlay/);
    await peek(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const p = await box(page, '.db-peek');
    const leaf = await box(page, '.ws-leaf-content');
    expect(p.y).toBeGreaterThanOrEqual(leaf.y - 1);
    expect(p.x + p.width).toBeLessThanOrEqual(leaf.x + leaf.width + 1);
    await expect.poll(() => contextFile(page)).toBe('Tracker/Rooftop garden.md');
    await page.keyboard.press('Escape');
    await expect(peek(page)).toHaveCount(0);
    await expect.poll(() => contextFile(page)).toBe('Notes/Review.md');
  });

  test('a peek opened from a database card on a canvas closes with its button and with Escape', async ({ app: page }) => {
    await setup(page);
    const canvas = { nodes: [{ id: 'db', type: 'file', file: 'Tracker/Tracker.base', x: 0, y: 0, width: 640, height: 420 }], edges: [] };
    await seed(page, { 'Notes/Map.canvas': JSON.stringify(canvas) });
    await openFile(page, 'Notes/Map.canvas');
    const name = page.locator('.cv-node .db-root .db-tr', { hasText: 'Rooftop garden' }).locator('.bs-filename');
    await expect(name).toHaveCount(1, { timeout: 20_000 });
    const openPeek = async () => {
      await name.click();
      if (!(await peek(page).count())) await name.click();
      await expect(peek(page)).toHaveClass(/is-overlay/);
      await peek(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    };
    await openPeek();
    await peek(page).getByRole('button', { name: 'Close side peek' }).click();
    await expect(peek(page)).toHaveCount(0);

    await openPeek();
    // A click inside the peek must not hand the keyboard to the canvas behind it.
    await peek(page).locator('.db-peek-scroll').click({ position: { x: 20, y: 20 } });
    await page.keyboard.press('Escape');
    await expect(peek(page)).toHaveCount(0);
    await expect(page.locator('.cv-node')).toHaveCount(1);
  });

  test('two embeds in one note share a single peek', async ({ app: page }) => {
    await setup(page);
    await seed(page, { 'Notes/Two.md': '# Two views\n\n![[Tracker.base]]\n\n![[Tracker.base#List]]\n' });
    await openFile(page, 'Notes/Two.md');
    const embeds = page.locator('.db-root.is-embed');
    await expect(embeds).toHaveCount(2, { timeout: 20_000 });
    await embeds.nth(0).locator('.db-tr', { hasText: 'Mural' }).locator('.bs-filename').click();
    await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Mural.md');
    // The overlay covers the right of the note, so click the visible start of the row.
    const listRow = embeds.nth(1).locator('.db-list-row', { hasText: 'Seed swap' });
    await embeds.nth(1).scrollIntoViewIfNeeded();
    await expect(listRow).toBeVisible();
    await listRow.click({ position: { x: 60, y: 12 } });
    await expect(peek(page)).toHaveCount(1);
    await expect(peek(page)).toHaveAttribute('data-path', 'Tracker/Seed swap.md');
    await expect.poll(() => contextFile(page)).toBe('Tracker/Seed swap.md');
    await page.keyboard.press('Escape');
    await expect(peek(page)).toHaveCount(0);
    await expect.poll(() => contextFile(page)).toBe('Notes/Two.md');
  });

  test('Escape closes the innermost thing first: popovers, editors and search before the peek', async ({ app: page }) => {
    await setup(page);
    await row(page, 'Rooftop garden').locator('.bs-filename').click();
    await expect(peek(page)).toBeVisible();

    // A select editor inside the peek.
    await peek(page).locator('.db-peek-value[aria-label="Edit status"]').click();
    await expect(page.locator('.db-option-picker')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.db-option-picker')).toHaveCount(0);
    await expect(peek(page)).toBeVisible();

    // A filter pill's popover in the view.
    await page.locator('.db-pill').first().click();
    await expect(page.locator('.db-pop')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.db-pop')).toHaveCount(0);
    await expect(peek(page)).toBeVisible();

    // The search field clears itself first.
    await page.locator('.db-tool[aria-label="Search"]').click();
    await page.keyboard.type('gar');
    await page.keyboard.press('Escape');
    await expect(page.locator('input[aria-label="Search this database"]')).toHaveCount(0);
    await expect(peek(page)).toBeVisible();

    await peek(page).focus();
    await page.keyboard.press('Escape');
    await expect(peek(page)).toHaveCount(0);
  });

  test('peek screenshots in every theme', async ({ app: page }) => {
    test.skip(!SHOTS, 'set DB_PEEK_SHOTS to a folder to save screenshots');
    test.setTimeout(180_000);
    await setup(page);
    for (const [tag, theme] of [['default', ''], ['editorial', 'builtin:editorial'], ['instrument', 'builtin:instrument'], ['mosaic', 'builtin:mosaic']]) {
      for (const scheme of ['light', 'dark'] as const) {
        await setTheme(page, theme, scheme);
        await page.waitForTimeout(500);
        for (const [w, h] of [[1440, 900], [900, 600]] as const) {
          await page.setViewportSize({ width: w, height: h });
          await rightSidebar(page, true);
          await row(page, 'Rooftop garden').locator('.bs-filename').click();
          // At 900 px the peek fills the tab, so there is no row to hover.
          if (w === 1440) await row(page, 'Library kiosk').locator('.db-td.is-first').hover();
          await page.waitForTimeout(250);
          await peek(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
          await page.screenshot({ path: `${SHOTS}/${tag}-${scheme}-${w}.png` });
          await page.keyboard.press('Escape');
        }
      }
    }
  });
});
