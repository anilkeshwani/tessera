import type { Locator, Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, openFile, seedProjects } from './databases_helpers';

/*
 * Pressing the button that opened a menu or popover closes it, and the click that follows does not
 * reopen it. Escape closes it and returns focus to the button; Enter and Space on the focused
 * button toggle it the same way. A second right-click elsewhere still moves a context menu.
 */

test.skip(({ isMobile }) => !!isMobile, 'Menus are bottom sheets on touch');
test.use({ viewport: { width: 1440, height: 900 } });

interface Trigger {
  name: string;
  /** Prepares the page and returns the button. */
  prepare: (page: Page) => Promise<Locator>;
  /** The open menu or popover. */
  open: (page: Page) => Locator;
}

const MENU = (page: Page) => page.locator('.menu-layer .menu').first();
const POPOVER = (page: Page) => page.locator('.db-pop').first();

const pane = (id: string) => async (page: Page) => {
  await page.evaluate((p) => window.__tessera!.workspace.revealPane(p), id);
};

const TRIGGERS: Trigger[] = [
  {
    name: 'pane header more options',
    prepare: async (page) => {
      await openFile(page, 'Tracker/Tracker.base');
      return page.locator('.ws-view-actions').getByRole('button', { name: 'More options' }).first();
    },
    open: MENU,
  },
  {
    name: 'explorer sort menu',
    prepare: async (page) => {
      await pane('file-explorer')(page);
      return page.getByRole('button', { name: 'Change sort order' });
    },
    open: MENU,
  },
  {
    name: 'backlinks sort menu',
    prepare: async (page) => {
      await openFile(page, 'Tracker/Tracker.base');
      await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('right', true));
      await pane('backlinks')(page);
      return page.locator('.bl').getByRole('button', { name: 'Sort order' });
    },
    open: MENU,
  },
  {
    name: 'all properties sort menu',
    prepare: async (page) => {
      await pane('all-properties')(page);
      return page.locator('.pr-all, .ps-toolbar').getByRole('button', { name: 'Sort order' }).first();
    },
    open: MENU,
  },
  {
    name: 'tab list',
    prepare: async (page) => {
      await page.evaluate(async () => {
        const app = window.__tessera!;
        for (let i = 0; i < 40; i++) {
          const p = `Tab overflow/Note ${i}.md`;
          await app.vault.create(p, `# Note ${i}\n`);
          await app.workspace.openFile(p, { target: 'tab' });
        }
      });
      await expect(page.locator('.cm-content:visible')).toBeFocused();
      return page.getByRole('button', { name: 'Show all tabs' });
    },
    open: MENU,
  },
  {
    name: 'database add view menu',
    prepare: async (page) => {
      await openFile(page, 'Tracker/Tracker.base');
      return page.getByRole('button', { name: 'Add a view' });
    },
    open: MENU,
  },
  {
    name: 'database more ways to add menu',
    prepare: async (page) => {
      await openFile(page, 'Tracker/Tracker.base');
      return page.getByRole('button', { name: 'More database actions' });
    },
    open: MENU,
  },
  {
    name: 'database sort panel',
    prepare: async (page) => {
      await openFile(page, 'Tracker/Tracker.base');
      return page.locator('.db-tool[aria-label="Sort"]');
    },
    open: POPOVER,
  },
  {
    name: 'database column header menu',
    prepare: async (page) => {
      await openFile(page, 'Tracker/Tracker.base');
      return page.locator('.db-th-btn').nth(1);
    },
    open: POPOVER,
  },
  {
    name: 'calendar month and year picker',
    prepare: async (page) => {
      await pane('calendar')(page);
      return page.getByRole('button', { name: 'Choose month and year' });
    },
    open: (page) => page.locator('.cal-picker'),
  },
];

async function setup(page: Page): Promise<void> {
  await boot(page);
  await seedProjects(page);
}

for (const t of TRIGGERS) {
  test.describe(t.name, () => {
    test('a second press closes the menu and a third opens it again', async ({ app: page }) => {
      await setup(page);
      const button = await t.prepare(page);
      const open = t.open(page);
      await expect(button).toBeVisible();
      const expanded = await button.getAttribute('aria-expanded');

      await button.click();
      await expect(open).toBeVisible();
      if (expanded !== null) await expect(button).toHaveAttribute('aria-expanded', 'true');

      await button.click();
      await expect(open).toHaveCount(0);
      // A reopen from the click that follows the press would land within a few frames.
      await page.waitForTimeout(400);
      await expect(open).toHaveCount(0);
      if (expanded !== null) await expect(button).toHaveAttribute('aria-expanded', 'false');

      await button.click();
      await expect(open).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(open).toHaveCount(0);
      await expect(button).toBeFocused();
    });

    test('Enter and Space on the focused button toggle it', async ({ app: page }) => {
      await setup(page);
      const button = await t.prepare(page);
      const open = t.open(page);
      await button.focus();
      for (const key of ['Enter', 'Space']) {
        await page.keyboard.press(key);
        await expect(open).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(open).toHaveCount(0);
        await expect(button).toBeFocused();
      }
    });
  });
}

test('pressing an unrelated place closes the menu and a second right-click moves a context menu', async ({ app: page }) => {
  await setup(page);
  await pane('file-explorer')(page);
  const rows = page.locator('.fx-row, .tree-item, [role="treeitem"]');
  await rows.nth(0).click({ button: 'right' });
  await expect(MENU(page)).toBeVisible();
  const first = (await MENU(page).boundingBox())!;
  await rows.nth(1).click({ button: 'right' });
  await expect(page.locator('.menu-layer .menu')).toHaveCount(1);
  await expect.poll(async () => (await MENU(page).boundingBox())!.y).not.toBe(first.y);
  await page.mouse.click(700, 500);
  await expect(page.locator('.menu-layer')).toHaveCount(0);
});
