import type { Locator, Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, read, seed, setTheme } from './databases_helpers';

const themes = ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'];
test.skip(({ isMobile }) => !!isMobile, 'Desktop layout regressions');
test.use({ timezoneId: 'Europe/Berlin' });
const original = '---\r\nscore:  7 # keep spacing\r\nstatus: "Planned" # keep quotes\r\ndone: false\r\nmeeting: 2026-01-02T10:00:00+01:00\r\n---\r\nAn invented observation.\r\n';
const database = `filters:
  and:
    - file.inFolder("Layout fixture")
    - file.ext == "md"
formulas:
  page: file.asLink()
views:
  - type: table
    name: Table
    order: [file.name, score, status, done]
    columnSize:
      file.name: 800
  - type: table
    name: Without name
    order: [formula.page, score, status, done]
  - type: kanban
    name: Board
    order: [description, status, done, tags, file.name]
`;

async function view(page: Page, name: string) {
  await expect(page.locator('.db-tab').first()).toBeAttached();
  const tab = page.getByRole('tab', { name, exact: true });
  const compact = page.getByRole('button', { name: /^Switch view:/ });
  const more = page.getByRole('button', { name: 'More views', exact: true });
  // The tab strip picks tabs, an overflow button or one compact button after it measures itself.
  await expect(tab.or(compact).or(more).filter({ visible: true }).first()).toBeVisible();
  if (await tab.isVisible()) await tab.click();
  else {
    await (await compact.isVisible() ? compact : more).click();
    await page.getByRole('menuitemcheckbox', { name, exact: true }).click();
  }
  const label = page.locator('.db-tab.is-active:visible > span, .db-view-switch:visible > span');
  await expect(label).toHaveText(name);
  expect(await label.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const pane = el.closest('.db-root')!.getBoundingClientRect();
    const button = el.parentElement!.getBoundingClientRect();
    return [...range.getClientRects()].every((r) => r.left >= Math.max(pane.left, button.left) && r.right <= Math.min(pane.right, button.right) + 1);
  })).toBe(true);
}

async function inside(control: Locator, container: Locator) {
  const c = (await control.boundingBox())!;
  const b = (await container.boundingBox())!;
  expect(c.width).toBeGreaterThan(0);
  expect(c.x).toBeGreaterThanOrEqual(b.x);
  expect(c.x + c.width).toBeLessThanOrEqual(b.x + b.width + 1);
  expect(await control.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  })).toBe(true);
}

for (const theme of themes) for (const scheme of ['light', 'dark'] as const) {
  test.describe(`${theme || 'default'} ${scheme}`, () => {
    test.beforeEach(async ({ app: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await boot(page);
      await setTheme(page, theme, scheme);
      await seed(page, {
        'Layout fixture/Alpha.md': original,
        'Layout fixture/Beta.md': '---\nscore: 3\nstatus: Done\ndone: true\n---\nA second invented observation.\n',
        'Layout fixture.base': database,
      });
      await openFile(page, 'Layout fixture.base');
      await expect(page.locator('.db-tbody .db-tr')).toHaveCount(2);
    });

    test('toolbar fits narrow panes and the docked peek', async ({ app: page }) => {
      for (const size of [{ width: 900, height: 600 }, { width: 1100, height: 700 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(size);
        await page.evaluate(() => {
          window.__tessera!.workspace.toggleSidebar('left', true);
          window.__tessera!.workspace.toggleSidebar('right', true);
        });
        await inside(page.locator('.db-new-main'), page.locator('.db-root'));
        await view(page, 'Without name');
        await view(page, 'Table');
        await page.locator('.db-header').getByRole('button', { name: 'Search', exact: true }).click();
        await page.getByRole('searchbox', { name: 'Search this database' }).fill('Alpha');
        await expect(page.locator('.db-tbody .db-tr')).toHaveCount(1);
        await inside(page.locator('.db-new-main'), page.locator('.db-root'));
        await page.getByRole('searchbox', { name: 'Search this database' }).press('Escape');
        await expect(page.locator('.db-tbody .db-tr')).toHaveCount(2);
        await page.screenshot({ path: test.info().outputPath(`toolbar-${size.width}.png`) });
      }
      await page.locator('.bs-filename').first().click();
      await expect(page.locator('.db-peek')).toBeVisible();
      await inside(page.locator('.db-new-main'), page.locator('.db-root'));
      await view(page, 'Without name');
      await page.getByRole('button', { name: 'Close side peek', exact: true }).click();
      for (const width of [320, 400, 600, 800]) {
        await page.locator('.db-frame').evaluate((el, width) => { (el as HTMLElement).style.width = `${width}px`; }, width);
        await inside(page.locator('.db-new-main'), page.locator('.db-root'));
        await view(page, 'Table');
        await view(page, 'Without name');
        if (width === 320) {
          await page.locator('.db-new-more').click();
          await page.getByRole('menuitem', { name: 'Group', exact: true }).click();
          await expect(page.getByRole('dialog', { name: 'Group', exact: true })).toBeVisible();
          await page.keyboard.press('Escape');
          await page.getByRole('button', { name: /^Switch view:/ }).focus();
          await page.keyboard.press('Enter');
          await expect(page.getByRole('menuitemcheckbox', { name: 'Table', exact: true })).toBeVisible();
          await page.keyboard.press('Escape');
        }
      }
    });

    test('wide name columns keep the peek button beside visible text', async ({ app: page }) => {
      for (const size of [{ width: 1100, height: 700 }, { width: 900, height: 600 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(size);
        const row = page.locator('.db-tr[data-path="Layout fixture/Alpha.md"]');
        await row.locator('.bs-filename').hover();
        await inside(row.locator('.db-open-btn'), page.locator('.db-scroll'));
        const name = (await row.locator('.bs-filename').boundingBox())!;
        expect((await row.locator('.db-open-btn').boundingBox())!.x - name.x - name.width).toBeLessThan(16);
        await row.locator('.db-open-btn').click();
        await expect(page.locator('.db-peek-title')).toHaveText('Alpha');
        if ((await page.locator('.db-root').boundingBox())!.width >= 320) {
          const other = page.locator('.db-tr[data-path="Layout fixture/Beta.md"]');
          await other.locator('.bs-filename').hover();
          await inside(other.locator('.db-open-btn'), page.locator('.db-scroll'));
          await other.locator('.db-open-btn').click();
          await expect(page.locator('.db-peek-title')).toHaveText('Beta');
        }
        await page.getByRole('button', { name: 'Close side peek', exact: true }).click();
      }
    });

    test('rows without names offer peek and self links use row open rules', async ({ app: page }) => {
      await page.setViewportSize({ width: 900, height: 600 });
      await view(page, 'Without name');
      const row = page.locator('.db-tr[data-path="Layout fixture/Alpha.md"]');
      await row.locator('.db-link-chip').hover();
      await inside(row.locator('.db-row-peek'), page.locator('.db-scroll'));
      await row.locator('.db-row-peek').click();
      await expect(page.locator('.db-peek-title')).toHaveText('Alpha');
      await page.getByRole('button', { name: 'Close side peek', exact: true }).click();
      await row.locator('.db-link-chip').click();
      await expect(page.locator('.db-peek-title')).toHaveText('Alpha');
      expect(await page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Layout fixture.base');
      await page.getByRole('button', { name: 'Close side peek', exact: true }).click();
      await row.locator('.db-link-chip').click({ modifiers: ['ControlOrMeta'] });
      await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Layout fixture/Alpha.md');
      expect(await page.evaluate(() => window.__tessera!.workspace.leavesForFile('Layout fixture.base').length)).toBe(1);
    });

    test('cell undo and redo preserve exact frontmatter bytes', async ({ app: page }) => {
      await page.setViewportSize({ width: 1100, height: 700 });
      await view(page, 'Without name');
      const cell = page.locator('.db-tr[data-path="Layout fixture/Alpha.md"] [data-col="score"]');
      await cell.dblclick();
      const input = page.getByRole('textbox', { name: 'Edit score', exact: true });
      await input.fill('19');
      await input.press('Enter');
      await expect.poll(() => read(page, 'Layout fixture/Alpha.md')).toContain('score:  19 # keep spacing');
      const changed = await read(page, 'Layout fixture/Alpha.md');
      await page.locator('.db-scroll').focus();
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(() => read(page, 'Layout fixture/Alpha.md')).toBe(original);
      await page.keyboard.press('ControlOrMeta+Shift+Z');
      await expect.poll(() => read(page, 'Layout fixture/Alpha.md')).toBe(changed);
    });

    test('datetime values wrap within their properties column in visual mode', async ({ app: page }) => {
      await page.setViewportSize({ width: 900, height: 600 });
      await page.evaluate(() => {
        window.__tessera!.settings.set('editor', 'dateTimeFormat', 'YYYY-MM-DD HH:mm [(UTC] Z[)]');
        return window.__tessera!.workspace.openFile('Layout fixture/Alpha.md', { state: { mode: 'visual' } });
      });
      const field = page.getByRole('button', { name: 'Edit date and time', exact: true }).first();
      await expect(field).toBeVisible();
      await expect(field).toHaveText('2026-01-02 10:00 (UTC +01:00)');
      await field.evaluate((el) => { (el.closest('.pp') as HTMLElement).style.width = '260px'; });
      const geometry = await field.evaluate((el) => {
        const cell = el.closest('.pp-value-cell')!;
        const label = cell.previousElementSibling!;
        const r = document.createRange();
        r.selectNodeContents(el);
        const c = cell.getBoundingClientRect();
        const l = label.getBoundingClientRect();
        return { overlap: [...r.getClientRects()].some((r) => r.left < c.left || r.right > c.right + 1), separate: c.left >= l.right || c.top >= l.bottom, aligned: c.top >= l.top - 1 };
      });
      expect(geometry).toEqual({ overlap: false, separate: true, aligned: true });
      await page.screenshot({ path: test.info().outputPath('datetime.png') });
    });

    test('macOS first view clears the sidebar drag region', async ({ app: page }) => {
      await page.setViewportSize({ width: 900, height: 600 });
      await page.evaluate(() => document.body.classList.add('is-electron-mac'));
      const button = page.locator('.ws-ribbon-items .ws-ribbon-btn').first();
      await expect(button).toBeVisible();
      const overlap = await button.evaluate((el) => {
        const b = el.getBoundingClientRect();
        const h = document.querySelector('.ws-sidebar.is-left .ws-sidebar-head')!.getBoundingClientRect();
        return Math.max(0, Math.min(b.right, h.right) - Math.max(b.left, h.left)) * Math.max(0, Math.min(b.bottom, h.bottom) - Math.max(b.top, h.top));
      });
      expect(overlap).toBe(0);
      const band = () => page.locator('.ws-ribbon').evaluate((el) => {
        const style = getComputedStyle(el, '::before');
        return { region: style.getPropertyValue('-webkit-app-region'), height: parseFloat(style.height), display: style.display };
      });
      expect((await band()).region).toBe('drag');
      expect((await band()).height).toBe((await button.boundingBox())!.y);
      expect(await button.evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
      expect(await page.locator('.ws-ribbon').evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region'))).toBe('no-drag');
      await button.click({ position: { x: 1, y: 1 } });
      await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.sidebarOpen('left'))).toBe(false);
      expect((await band()).region).toBe('drag');
      await page.locator('.ws-ribbon-items').click({ button: 'right', position: { x: 24, y: 300 } });
      await expect(page.getByRole('menuitem', { name: 'Reset ribbon' })).toBeVisible();
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.documentElement.classList.add('is-fullscreen'));
      expect((await band()).display).toBe('none');
      await expect(button).toBeInViewport();
    });
  });
}

for (const theme of themes) for (const scheme of ['light', 'dark'] as const) test(`${theme || 'default'} ${scheme}: board suggestions reject free text and many stored lanes render lazily`, async ({ app: page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  await setTheme(page, theme, scheme);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    for (let start = 0; start < 790; start += 50) await Promise.all(Array.from({ length: Math.min(50, 790 - start) }, (_, j) => {
      const i = start + j;
      return app.vault.create(`Layout fixture/Observation ${String(i).padStart(3, '0')}.md`,
        `---\ndescription: A unique invented description ${String(i).padStart(3, '0')}\nstatus: ${i % 2 ? 'Planned' : 'Done'}\ndone: ${i % 3 === 0}\ntags: [sample]\n---\nInvented observation ${i}.\n`);
    }));
    await (app.metadata as unknown as { idle(): Promise<void> }).idle();
  });
  await seed(page, { 'Layout fixture.base': database });
  await openFile(page, 'Layout fixture.base');
  await view(page, 'Board');
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect(page.getByRole('button', { name: 'Group by status', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Group by description', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Group by status', exact: true }).click();
  await expect(page.locator('.db-lane')).toHaveCount(3);
  await seed(page, { 'Many lanes.base': database.replace('name: Board', 'name: Board\n    groupBy:\n      property: description\n      direction: ASC') });
  await openFile(page, 'Many lanes.base');
  await view(page, 'Board');
  await expect(page.locator('.db-board')).toBeVisible();
  await expect.poll(() => read(page, 'Layout fixture.base')).toContain('property: status');
  expect(await read(page, 'Many lanes.base')).toContain('property: description');
  expect(await page.locator('.db-lane').count()).toBeLessThan(15);
  await page.locator('.db-board').focus();
  await page.keyboard.press('End');
  await expect(page.locator('.db-lane').filter({ hasText: 'A unique invented description 789' })).toBeVisible();
  expect(await page.locator('.db-lane').count()).toBeLessThan(15);
  await page.screenshot({ path: test.info().outputPath('board.png') });
});

test('a visible row keeps keyboard focus while the table scrolls', async ({ app: page }) => {
  await page.setViewportSize({ width: 1100, height: 700 });
  await boot(page);
  const notes = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`Layout fixture/Observation ${String(i).padStart(3, '0')}.md`, '---\nscore: 7\n---\nAn invented observation.\n']));
  await seed(page, { ...notes, 'Layout fixture.base': database });
  await openFile(page, 'Layout fixture.base');
  const button = page.locator('.db-tr[data-path="Layout fixture/Observation 005.md"] .db-open-btn');
  await button.focus();
  await page.locator('.db-scroll').evaluate(async (el) => {
    el.scrollTop = 36;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
  });
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.db-peek-title')).toHaveText('Observation 005');
});
