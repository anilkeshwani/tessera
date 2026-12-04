import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './harness';
import { boot, closeOverlays, MAIN_NOTE, openMainNote, pickTheme, settle, SKIN_IDS } from './skin_acceptance_support';

/*
 * The command palette and quick switcher are one dialog with scopes (commands, notes, headings, tags,
 * settings), section heads, a count in the footer and screen-reader semantics. Desktop only: the flows
 * are keyboard driven and the footer is hidden on phones.
 */

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
test.skip(({ isMobile }) => !!isMobile, 'keyboard flows on desktop');

const input = (page: Page) => page.locator('.suggest-input');
const selected = (page: Page) => page.locator('.suggest-item.is-selected');
const tab = (page: Page, name: string) => page.getByRole('tab', { name: new RegExp(`^${name}`) });
const count = (page: Page) => page.locator('.suggest-count');

async function openPalette(page: Page, via: 'commands' | 'notes' = 'commands'): Promise<void> {
  await page.evaluate((id) => window.__tessera!.commands.execute(id), via === 'commands' ? 'command-palette:open' : 'switcher:open');
  await expect(input(page)).toBeFocused();
  await expect(page.locator('.suggest-item').first()).toBeVisible();
}

async function seedRecents(page: Page, ids: string[]): Promise<void> {
  await page.evaluate((recent) => window.__tessera!.settings.setData('command-palette', { pinned: [], recent }), ids);
}

test.describe('palette scopes and sections', () => {
  test.beforeEach(async ({ app: page }) => {
    await boot(page, 'light');
    await openMainNote(page);
  });

  test('opens with real group heads and listbox semantics', async ({ app: page }) => {
    await seedRecents(page, ['app:open-settings', 'workspace:split-right']);
    await openPalette(page);
    const heads = page.locator('.suggest-head');
    await expect(heads).toHaveCount(2);
    await expect(heads.nth(0)).toHaveText('Recently used');
    await expect(heads.nth(1)).toHaveText('Commands');
    // Heads are groups named by their own text; they own the options of their section.
    for (const i of [0, 1]) {
      const head = heads.nth(i);
      await expect(head).toHaveAttribute('role', 'group');
      const labelId = await head.getAttribute('aria-labelledby');
      await expect(page.locator(`#${labelId}`)).toHaveText(i === 0 ? 'Recently used' : 'Commands');
    }
    const owned = (await heads.nth(0).getAttribute('aria-owns'))!.split(' ');
    expect(owned).toEqual(['sg-0', 'sg-1']);
    await expect(page.locator('#sg-0')).toHaveAttribute('role', 'option');
    await expect(page.locator('#sg-0')).toHaveAttribute('aria-posinset', '1');
    await expect(page.locator('#sg-0')).toHaveAttribute('aria-setsize', /^\d+$/);
    // Heads are not options and cannot be selected or focused.
    await expect(page.locator('.suggest-head[role="option"], .suggest-head[tabindex]')).toHaveCount(0);
    // The input is a combobox that controls the listbox and names the active option.
    await expect(input(page)).toHaveAttribute('role', 'combobox');
    await expect(input(page)).toHaveAttribute('aria-expanded', 'true');
    const listId = await input(page).getAttribute('aria-controls');
    await expect(page.locator(`#${listId}`)).toHaveAttribute('role', 'listbox');
    await expect(input(page)).toHaveAttribute('aria-activedescendant', 'sg-0');
    await expect(page.locator('[role="dialog"][aria-modal="true"]')).toHaveAttribute('aria-label', /palette/i);
    await expect(page.getByRole('tablist', { name: 'Search scope' })).toBeVisible();
    await expect(tab(page, 'Commands')).toHaveAttribute('aria-selected', 'true');
    await expect(count(page)).toHaveAttribute('role', 'status');
  });

  test('arrow keys skip section heads and wrap, and the list never cuts a row', async ({ app: page }) => {
    await seedRecents(page, ['app:open-settings', 'workspace:split-right']);
    await openPalette(page);
    const list = page.locator('.suggest-list');
    const rowHeight = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.suggest-list')!).getPropertyValue('--suggest-row')));
    const listHeight = await list.evaluate((el) => (el as HTMLElement).offsetHeight);
    expect(listHeight % rowHeight).toBe(0);

    const activeId = () => input(page).getAttribute('aria-activedescendant');
    expect(await activeId()).toBe('sg-0');
    await page.keyboard.press('ArrowDown');
    expect(await activeId()).toBe('sg-1');
    // From the last recent, the next press lands on the first command and not on the "Commands" head.
    await page.keyboard.press('ArrowDown');
    expect(await activeId()).toBe('sg-2');
    await expect(selected(page)).toHaveCount(1);
    await expect(page.locator('.suggest-head.is-selected')).toHaveCount(0);
    await page.keyboard.press('ArrowUp');
    expect(await activeId()).toBe('sg-1');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    // Wrapped to the last command; it is fully inside the list.
    const total = Number(await selected(page).getAttribute('aria-setsize'));
    expect(await activeId()).toBe(`sg-${total - 1}`);
    const inside = async () => {
      const l = (await list.boundingBox())!;
      const r = (await selected(page).boundingBox())!;
      return r.y >= l.y - 0.5 && r.y + r.height <= l.y + l.height + 0.5;
    };
    await expect.poll(inside).toBe(true);
    // Back at the first option, the section head above it is visible again.
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBe(0);
    await expect(page.locator('.suggest-head').first()).toBeInViewport();
    // Paging down never rests half a row below the fold either.
    await page.keyboard.press('PageDown');
    await expect.poll(inside).toBe(true);
    await page.keyboard.press('PageDown');
    await expect.poll(inside).toBe(true);
  });

  test('a command that ran moves to Recently used', async ({ app: page }) => {
    await seedRecents(page, []);
    await openPalette(page);
    await expect(page.locator('.suggest-head')).toHaveText(['Commands']);
    await input(page).fill('toggle left sidebar');
    await expect(page.locator('.suggest-item').first()).toContainText('left sidebar', { ignoreCase: true });
    await page.keyboard.press('Enter');
    await expect(page.locator('.suggest-input')).toHaveCount(0);
    await openPalette(page);
    await expect(page.locator('.suggest-head').first()).toHaveText('Recently used');
    await expect(page.locator('#sg-0')).toContainText('left sidebar', { ignoreCase: true });
    // Recents persist with the vault's palette data and the section is capped.
    const data = await page.evaluate(() => window.__tessera!.settings.data<{ recent: string[] }>('command-palette', { recent: [] }));
    expect(data.recent).toHaveLength(1);
    // A short query keeps the section for matching recents; a long one ranks every match together.
    await input(page).fill('tog');
    await expect(page.locator('.suggest-head').first()).toHaveText('Recently used');
    await input(page).fill('toggle left sidebar');
    await expect(page.locator('.suggest-head')).toHaveCount(0);
  });

  test('prefixes, Tab and the mouse switch scope; Backspace on an empty query goes back', async ({ app: page }) => {
    await openPalette(page);
    const placeholder = (text: string) => expect(input(page)).toHaveAttribute('placeholder', text);
    await placeholder('Type a command...');

    await page.keyboard.type('/');
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-selected', 'true');
    await expect(input(page)).toHaveValue('');
    await placeholder('Find or create a note...');
    await page.keyboard.type('glass');
    await expect(page.locator('.suggest-item').first()).toContainText('Glass basin');
    await page.keyboard.press('Backspace');
    await expect(input(page)).toHaveValue('glas');
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-selected', 'true');
    await input(page).fill('');

    await page.keyboard.type('#');
    await expect(tab(page, 'Headings')).toHaveAttribute('aria-selected', 'true');
    await placeholder('Jump to a heading...');
    await expect(page.locator('.suggest-item')).toContainText(['Connections', 'Observation']);
    await page.keyboard.type('obs');
    await expect(page.locator('.suggest-item')).toHaveCount(1);
    await expect(count(page)).toContainText(/^1 of \d+ headings$/);
    await input(page).fill('');

    // A prefix typed in a prefixed scope switches again; Backspace on empty returns to the opening scope.
    await page.keyboard.type('@');
    await expect(tab(page, 'Tags')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.suggest-item')).toContainText(['field-notes', 'tide-pool']);
    await page.keyboard.press('Backspace');
    await expect(tab(page, 'Commands')).toHaveAttribute('aria-selected', 'true');
    await placeholder('Type a command...');
    // Backspace in the opening scope does nothing.
    await page.keyboard.press('Backspace');
    await expect(tab(page, 'Commands')).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.type(',');
    await expect(tab(page, 'Settings')).toHaveAttribute('aria-selected', 'true');
    await placeholder('Find a setting...');
    await input(page).fill('');

    // Tab cycles forward through every scope and Shift+Tab goes back; the query stays.
    await page.keyboard.press('Backspace');
    await input(page).fill('go');
    const order = ['Notes', 'Headings', 'Tags', 'Settings', 'Commands'];
    for (const name of order) {
      await page.keyboard.press('Tab');
      await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true');
      await expect(input(page)).toHaveValue('go');
    }
    await page.keyboard.press('Shift+Tab');
    await expect(tab(page, 'Settings')).toHaveAttribute('aria-selected', 'true');
    await expect(input(page)).toBeFocused();

    // The mouse switches too and leaves the input focused.
    await tab(page, 'Notes').click();
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-selected', 'true');
    await expect(input(page)).toBeFocused();
    await expect(page.locator('.modal-suggest')).toHaveCount(1);
  });

  test('the command shortcut opens Commands, the switcher shortcut opens Notes, and either command moves an open palette', async ({ app: page }) => {
    await page.locator('.ws-status').click({ position: { x: 2, y: 2 } }).catch(() => {});
    const mod = await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Meta' : 'Control'));
    await page.keyboard.press(`${mod}+Shift+p`);
    await expect(input(page)).toBeFocused();
    await expect(tab(page, 'Commands')).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => window.__tessera!.commands.execute('switcher:open'));
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.modal-suggest')).toHaveCount(1);
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await expect(tab(page, 'Commands')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.modal-suggest')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-suggest')).toHaveCount(0);
    await page.keyboard.press(`${mod}+p`);
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-selected', 'true');
    // Backspace returns to the scope the palette opened in, which is Notes here.
    await page.keyboard.type('>');
    await expect(tab(page, 'Commands')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Backspace');
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-selected', 'true');
  });

  test('the footer count follows the query', async ({ app: page }) => {
    await seedRecents(page, []);
    await openPalette(page);
    const total = await page.evaluate(() => window.__tessera!.commands.available().length);
    await expect(count(page)).toHaveText(`${total} commands`);
    await input(page).fill('tog');
    await expect(count(page)).toHaveText(new RegExp(`^\\d+ of ${total} commands$`));
    const shown = Number((await count(page).textContent())!.split(' ')[0]);
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(total);
    await input(page).fill('zzzzqqq');
    await expect(count(page)).toHaveText(`0 of ${total} commands`);
    await expect(page.locator('.suggest-empty')).toHaveText('No matching commands');
    await expect(page.locator('.suggest-footer .suggest-hint')).toContainText(['navigate', 'scope', 'dismiss']);
    await input(page).fill('');
    await expect(count(page)).toHaveText(`${total} commands`);
  });

  test('Settings scope jumps to a setting by name', async ({ app: page }) => {
    await openPalette(page);
    await page.keyboard.type(',tab size');
    await expect(page.locator('.suggest-item').first()).toContainText('Tab size');
    await expect(page.locator('.suggest-item').first()).toContainText('Editor');
    await page.keyboard.press('Enter');
    const row = page.locator('.modal-settings .setting-row', { has: page.locator('.setting-row-name', { hasText: /^Tab size$/ }) });
    await expect(row).toBeVisible();
    await expect(row).toHaveClass(/is-palette-target/);
    await expect(row).toBeInViewport();
    await closeOverlays(page);
    // A tab by name opens that tab.
    await openPalette(page);
    await page.keyboard.type(',appearance');
    await page.keyboard.press('Enter');
    await expect(page.locator('.modal-settings')).toBeVisible();
    await expect(page.locator('.modal-settings .setting-row-name', { hasText: /^Base color scheme$/ })).toBeVisible();
  });

  test('Headings scope moves the cursor to the heading; Tags scope searches the tag', async ({ app: page }) => {
    await openPalette(page);
    await page.keyboard.type('#observation');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor();
      return ed ? ed.getLine(ed.getCursor().line) : null;
    })).toBe('## Observation');
    await openPalette(page);
    await page.keyboard.type('@tide-pool');
    await expect(page.locator('.suggest-item').first()).toContainText('tide-pool');
    await page.keyboard.press('Enter');
    await expect(page.locator('.sr-input-field')).toHaveValue('tag:tide-pool');
    expect(MAIN_NOTE).toBeTruthy();
  });

  test('quick switcher keeps note search: open, create and aliases still work', async ({ app: page }) => {
    await openPalette(page, 'notes');
    await expect(tab(page, 'Notes')).toHaveAttribute('aria-selected', 'true');
    await expect(input(page)).toHaveAttribute('placeholder', 'Find or create a note...');
    await expect(count(page)).toHaveText(/^\d+ notes$/);
    await page.keyboard.type('moon inlet fieldwork');
    await expect(page.locator('.suggest-item').first()).toContainText('Moon inlet fieldwork');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Fieldwork/Moon inlet fieldwork.md');
    await expect(page.locator('.cm-content')).toBeFocused();
    await openPalette(page, 'notes');
    await page.keyboard.type('Brand new idea');
    await expect(page.locator('.suggest-item').last()).toContainText('Create "Brand new idea"');
    await page.keyboard.press('Shift+Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Brand new idea.md');
  });
});

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`skins ${scheme}`, () => {
    test(`each skin styles the palette through its tokens (${scheme})`, async ({ app: page }) => {
      await boot(page, scheme);
      const probe = () =>
        page.evaluate(() => {
          const css = (el: Element | null, p: string) => (el ? getComputedStyle(el).getPropertyValue(p) : null);
          const visible = (sel: string) => {
            const el = document.querySelector(sel);
            return !!el && getComputedStyle(el).display !== 'none';
          };
          const sel = document.querySelector('.suggest-item.is-selected');
          const mark = document.querySelector('.suggest-item mark');
          return {
            tabs: visible('.palette-scopes'),
            chip: visible('.palette-chip'),
            prompt: visible('.palette-prompt'),
            icon: visible('.suggest-item .sg-row-icon'),
            timing: visible('.suggest-timing'),
            markDecoration: css(mark, 'text-decoration-line'),
            selectedBg: css(sel, 'background-color'),
            selectedColor: css(sel, 'color'),
            headStyle: css(document.querySelector('.suggest-head'), 'font-style'),
            inlineCategory: css(document.querySelector('.sg-row-category'), 'order'),
          };
        });
      const open = async () => {
        await openMainNote(page);
        await openPalette(page);
        await input(page).fill('open');
        await expect(page.locator('.suggest-item').first()).toBeVisible();
        await page.waitForTimeout(250);
        return probe();
      };
      const base = await open();
      expect(base).toMatchObject({ tabs: true, chip: false, prompt: false, icon: true, timing: false, markDecoration: 'none' });
      await closeOverlays(page);

      await pickTheme(page, 'builtin:editorial');
      const editorial = await open();
      expect(editorial).toMatchObject({ tabs: false, chip: true, icon: false });
      await expect(page.locator('.palette-chip')).toHaveText('Commands');
      await page.locator('.palette-chip').click();
      await expect(tab(page, 'Notes')).toHaveAttribute('aria-selected', 'true').catch(async () => {
        // Tabs are hidden in this skin, so read the scope from the chip and the placeholder.
        await expect(page.locator('.palette-chip')).toHaveText('Notes');
      });
      await expect(input(page)).toHaveAttribute('placeholder', 'Find or create a note...');
      await closeOverlays(page);

      await pickTheme(page, 'builtin:instrument');
      const instrument = await open();
      expect(instrument).toMatchObject({ tabs: true, chip: false, prompt: true, icon: false, timing: true, markDecoration: 'underline' });
      const ms = await page.locator('.suggest-timing').textContent();
      expect(ms).toMatch(/^\d+\.\d ms$/);
      await closeOverlays(page);

      await pickTheme(page, 'builtin:mosaic');
      const mosaic = await open();
      expect(mosaic).toMatchObject({ tabs: false, chip: true });
      // The filled selected row keeps AA contrast for its text.
      const ratio = await page.evaluate(
        ([bg, fg]) => {
          const parse = (c: string) => (c.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
          const lum = ([r, g, b]: number[]) => {
            const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
          };
          const [a, b] = [lum(parse(bg!)), lum(parse(fg!))].sort((x, y) => y - x);
          return (a + 0.05) / (b + 0.05);
        },
        [mosaic.selectedBg, mosaic.selectedColor],
      );
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      await closeOverlays(page);
      await settle(page);
    });
  });
}

test('keys typed right after the shortcut reach the palette, including a "Category: name" query', async ({ app: page }) => {
  await boot(page, 'light');
  await openMainNote(page);
  const mod = await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Meta' : 'Control'));
  await page.locator('.ws-status').click({ position: { x: 2, y: 2 } }).catch(() => {});
  await page.keyboard.press(`${mod}+Shift+p`);
  await page.keyboard.type('Editor: toggle bold');
  await expect(input(page)).toHaveValue('Editor: toggle bold');
  await expect(tab(page, 'Commands')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${mod}+p`);
  await page.keyboard.type('#obs');
  await expect(tab(page, 'Headings')).toHaveAttribute('aria-selected', 'true');
  await expect(input(page)).toHaveValue('obs');
});

test('Enter typed before the palette finishes loading still runs the first match', async ({ app: page }) => {
  await boot(page, 'light');
  await openMainNote(page);
  const mod = await page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? 'Meta' : 'Control'));
  await page.locator('.ws-status').click({ position: { x: 2, y: 2 } }).catch(() => {});
  await page.keyboard.press(`${mod}+Shift+p`);
  await page.keyboard.type('toggle left sidebar');
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.__tessera!.settings.data<{ recent: string[] }>('command-palette', { recent: [] }).recent.length)).toBe(1);
  await expect(page.locator('.modal-suggest')).toHaveCount(0);
});

/** Holds back the palette chunk so the loading shell stays up long enough to type into. */
async function delayPaletteChunk(page: Page, ms = 1800): Promise<void> {
  await page.route(/openPalette-[^/]*\.js/, async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.fallback();
  });
}

test.describe('opening while the palette code loads', () => {
  test.beforeEach(async ({ app: page }) => {
    await boot(page, 'light');
    await openMainNote(page);
    await delayPaletteChunk(page);
  });

  test('Escape cancels the pending open and later typing reaches the editor', async ({ app: page }) => {
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await expect(input(page)).toBeFocused();
    await expect(page.locator('.palette-scopes')).toHaveCount(0);
    await page.keyboard.type('abc');
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-suggest')).toHaveCount(0);
    await page.locator('.cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('zqx');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(2600);
    await expect(page.locator('.modal-suggest')).toHaveCount(0);
    const text = await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue());
    expect(text).toContain('zqx');
    expect(text).not.toContain('abc');
  });

  test('Shift+Enter typed during the load creates the note, as it does on a loaded palette', async ({ app: page }) => {
    await page.evaluate(() => window.__tessera!.commands.execute('switcher:open'));
    await expect(input(page)).toBeFocused();
    await page.keyboard.type('Typed during load');
    await page.keyboard.press('Shift+Enter');
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile()), { timeout: 10_000 }).toBe('Typed during load.md');
  });

  test('ArrowDown then Enter typed during the load picks the second match', async ({ app: page }) => {
    await seedRecents(page, []);
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await expect(input(page)).toBeFocused();
    await page.keyboard.type('zoom');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('.modal-suggest')).toHaveCount(0, { timeout: 10_000 });
    const ran = await page.evaluate(() => {
      const id = window.__tessera!.settings.data<{ recent: string[] }>('command-palette', { recent: [] }).recent[0];
      return window.__tessera!.commands.get(id)?.name;
    });
    // "Zoom in" ranks first for this query, so the second match is "Zoom out".
    expect(ran).toBe('Zoom out');
  });

  test('an IME composition in progress is kept, and the palette appears after it ends', async ({ app: page }) => {
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await expect(input(page)).toBeFocused();
    await page.evaluate(() => {
      const el = document.querySelector<HTMLInputElement>('.suggest-input')!;
      el.dispatchEvent(new CompositionEvent('compositionstart'));
      el.value = 'toggle';
      el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    });
    await page.waitForTimeout(2600);
    await expect(page.locator('.palette-scopes')).toHaveCount(0);
    await expect(input(page)).toHaveValue('toggle');
    await page.evaluate(() => document.querySelector('.suggest-input')!.dispatchEvent(new CompositionEvent('compositionend')));
    await expect(page.locator('.palette-scopes')).toBeVisible();
    await expect(input(page)).toHaveValue('toggle');
    await expect(page.locator('.suggest-item').first()).toBeVisible();
  });
});

test.describe('rows follow the skin in every scope', () => {
  const SCOPE_QUERIES: [string, string][] = [['commands', 'open'], ['notes', '/field'], ['headings', '#o'], ['tags', '@t'], ['settings', ',f']];

  async function inScope(page: Page, [, q]: [string, string]): Promise<void> {
    await openPalette(page);
    await input(page).fill('');
    await page.keyboard.type(q);
    await expect(page.locator('.suggest-item').first()).toBeVisible();
    await page.waitForTimeout(150);
  }

  test('Editorial uses the index row style in all five scopes and keeps the footer on one line', async ({ app: page }) => {
    await boot(page, 'light');
    await pickTheme(page, 'builtin:editorial');
    await openMainNote(page);
    for (const sc of SCOPE_QUERIES) {
      await inScope(page, sc);
      const style = await page.evaluate(() => {
        const row = document.querySelector('.suggest-item .sg-row-text')!;
        return {
          leader: getComputedStyle(row, '::after').borderBottomStyle,
          icon: getComputedStyle(document.querySelector('.suggest-item .sg-row-icon')!).display,
          font: getComputedStyle(document.querySelector('.suggest-item .sg-row-title')!).fontFamily,
          footerLines: (() => {
            const f = document.querySelector<HTMLElement>('.suggest-footer')!;
            return { wraps: f.scrollHeight > f.clientHeight + 1, height: f.getBoundingClientRect().height };
          })(),
        };
      });
      expect(style.leader, `${sc[0]} leader`).toBe('dotted');
      expect(style.icon, `${sc[0]} icon`).toBe('none');
      expect(style.font, `${sc[0]} title font`).toMatch(/Newsreader|serif/i);
      expect(style.footerLines.wraps, `${sc[0]} footer wraps`).toBe(false);
      expect(style.footerLines.height, `${sc[0]} footer height`).toBeLessThan(48);
      await closeOverlays(page);
    }
  });

  test('Instrument keeps matched words whole and aligns the category column', async ({ app: page }) => {
    await boot(page, 'light');
    await pickTheme(page, 'builtin:instrument');
    await openMainNote(page);
    const measure = (): Promise<{ marks: number; flexParents: number; gaps: number; rights: number[]; asideLefts: number[]; caps: string[] }> =>
      page.evaluate(() => {
        const marks = [...document.querySelectorAll('.suggest-item mark.fuzzy-hit')];
        const flexParents = marks.filter((m) => /flex|grid|contents/.test(getComputedStyle(m.parentElement!).display)).length;
        // A name box with its marks unwrapped must measure the same, so no gap can sit between marks.
        let gaps = 0;
        for (const box of document.querySelectorAll<HTMLElement>('.suggest-item .sg-row-name, .suggest-item .sg-row-title:not(.has-category)')) {
          if (!box.querySelector('mark')) continue;
          const clone = box.cloneNode(false) as HTMLElement;
          clone.textContent = box.textContent;
          clone.style.cssText = 'position:absolute;visibility:hidden;max-width:none;overflow:visible;flex:none';
          box.parentElement!.appendChild(clone);
          const plain = clone.getBoundingClientRect().width;
          clone.remove();
          const range = document.createRange();
          range.selectNodeContents(box);
          if (Math.abs(range.getBoundingClientRect().width - plain) > 1.5) gaps++;
        }
        const cats = [...document.querySelectorAll('.suggest-item .sg-row-category')];
        return {
          marks: marks.length,
          flexParents,
          gaps,
          rights: cats.map((c) => Math.round(c.getBoundingClientRect().right)),
          asideLefts: cats.map((c) => Math.round(c.closest('.suggest-item')!.querySelector('.sg-row-aside')!.getBoundingClientRect().left)),
          caps: [...document.querySelectorAll('.suggest-item .sg-row-name')].map((n) => getComputedStyle(n, '::first-letter').textTransform),
        };
      });
    // Commands scope: fuzzy hits spread across a category row's name.
    await openPalette(page);
    await input(page).fill('tbo');
    await expect(page.locator('.suggest-item mark.fuzzy-hit').first()).toBeVisible();
    await page.waitForTimeout(150);
    const cmds = await measure();
    expect(cmds.marks, 'commands marks').toBeGreaterThan(1);
    expect(cmds.flexParents, 'commands marks are not flex items').toBe(0);
    expect(cmds.gaps, 'commands name text has no gaps').toBe(0);
    await page.screenshot({ path: '/private/tmp/claude-501/s/578021557085/scratchpad/r5-palette-results/instrument-commands.png' });
    // Without a query the category column shows every row's category at one right edge, left of the keycaps.
    await input(page).fill('');
    await page.waitForTimeout(150);
    const plain = await measure();
    expect(plain.rights.length).toBeGreaterThan(3);
    expect(new Set(plain.rights).size, 'category right edges').toBe(1);
    for (let i = 0; i < plain.rights.length; i++) expect(plain.rights[i]).toBeLessThanOrEqual(plain.asideLefts[i]);
    expect(plain.caps.every((c) => c === 'uppercase'), 'names capitalize the first letter').toBe(true);
    await closeOverlays(page);
    // Notes scope.
    await openPalette(page, 'notes');
    await page.keyboard.type('gbf');
    await expect(page.locator('.suggest-item mark.fuzzy-hit').first()).toBeVisible();
    await page.waitForTimeout(150);
    const notes = await measure();
    expect(notes.marks, 'notes marks').toBeGreaterThan(1);
    expect(notes.flexParents, 'notes marks are not flex items').toBe(0);
    expect(notes.gaps, 'notes name text has no gaps').toBe(0);
    await closeOverlays(page);
  });

  test('Instrument hides row icons in all five scopes and Mosaic fills the selected row in all five', async ({ app: page }) => {
    await boot(page, 'light');
    await pickTheme(page, 'builtin:instrument');
    await openMainNote(page);
    for (const sc of SCOPE_QUERIES) {
      await inScope(page, sc);
      expect(await page.evaluate(() => getComputedStyle(document.querySelector('.suggest-item .sg-row-icon')!).display), `instrument ${sc[0]} icon`).toBe('none');
      await closeOverlays(page);
    }
    await pickTheme(page, 'builtin:mosaic');
    await openMainNote(page);
    const accent = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
    expect(accent).not.toBe('');
    for (const sc of SCOPE_QUERIES) {
      await inScope(page, sc);
      const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.suggest-item.is-selected')!).backgroundColor);
      const probe = await page.evaluate((a) => {
        const el = document.createElement('i');
        el.style.color = a;
        document.body.appendChild(el);
        const c = getComputedStyle(el).color;
        el.remove();
        return c;
      }, accent);
      expect(bg, `mosaic ${sc[0]} selected`).toBe(probe);
      await closeOverlays(page);
    }
  });

  test('the Notes footer stays on one line at the dialog width with the count visible', async ({ app: page }) => {
    await boot(page, 'light');
    await openMainNote(page);
    await openPalette(page, 'notes');
    await input(page).fill('field');
    await expect(page.locator('.suggest-item').first()).toBeVisible();
    const m = await page.evaluate(() => {
      const f = document.querySelector<HTMLElement>('.suggest-footer')!;
      const c = document.querySelector<HTMLElement>('.suggest-count')!.getBoundingClientRect();
      const fr = f.getBoundingClientRect();
      return { wraps: f.scrollHeight > f.clientHeight + 1, countInside: c.left >= fr.left && c.right <= fr.right + 0.5 && c.bottom <= fr.bottom + 0.5, height: fr.height };
    });
    expect(m.wraps).toBe(false);
    expect(m.countInside).toBe(true);
    expect(m.height).toBeLessThan(48);
  });

  test('the Accent color setting is found by name under Editorial, where the skin calls it Ink', async ({ app: page }) => {
    await boot(page, 'light');
    await pickTheme(page, 'builtin:editorial');
    await openMainNote(page);
    await openPalette(page);
    await page.keyboard.type(',ink');
    await expect(page.locator('.suggest-item').first()).toContainText('Accent color');
    await page.keyboard.press('Enter');
    const row = page.locator('.modal-settings .setting-row', { has: page.locator('[data-accent-row]') });
    await expect(row).toHaveClass(/is-palette-target/);
    await expect(row).toBeInViewport();
  });
});

test('Mosaic selected rows keep 4.5:1 for every Accent glaze preset, in text, icon, keycaps and badges', async ({ app: page }) => {
  test.setTimeout(120_000);
  const presets = (JSON.parse(readFileSync(join(process.cwd(), 'docs/skins/mosaic/manifest.json'), 'utf8')) as { tessera: { accents?: { name: string; color: string }[] }; accents?: { name: string; color: string }[] });
  const accents = presets.accents ?? presets.tessera.accents ?? [];
  expect(accents.length).toBeGreaterThan(3);
  await boot(page, 'light');
  await pickTheme(page, 'builtin:mosaic');
  await openMainNote(page);
  const worst = async (): Promise<{ part: string; ratio: number }[]> =>
    page.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const rgba = (c: string): number[] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000';
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2], d[3] / 255];
      };
      const over = (top: number[], under: number[]) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3]));
      const lum = (c: number[]) => {
        const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
      };
      const ratio = (a: number[], b: number[]) => {
        const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
        return (x + 0.05) / (y + 0.05);
      };
      const cs = (el: Element | null, p: string) => getComputedStyle(el!).getPropertyValue(p);
      const row = document.querySelector('.suggest-item.is-selected')!;
      const bg = rgba(cs(row, 'background-color'));
      const out: { part: string; ratio: number }[] = [];
      const text = (part: string, el: Element | null, under = bg) => el && out.push({ part, ratio: ratio(rgba(cs(el, 'color')), under) });
      text('text', row.querySelector('.sg-row-title'));
      text('icon', row.querySelector('.sg-row-icon'));
      text('note', row.querySelector('.sg-row-note'));
      const kc = row.querySelector('.kc');
      if (kc) text('keycap', kc, over(rgba(cs(kc, 'background-color')), bg));
      const badge = row.querySelector('.sg-badge');
      if (badge) text('badge', badge, over(rgba(cs(badge, 'background-color')), bg));
      return out;
    });
  for (const accent of accents) {
    await page.evaluate((c) => window.__tessera!.settings.set('appearance', 'accent', c), accent.color);
    await settle(page);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--on-accent').trim())).not.toBe('');
    await openPalette(page);
    await input(page).fill('toggle');
    await expect(page.locator('.suggest-item.is-selected .kc').first()).toBeVisible();
    const rs = await worst();
    for (const r of rs) expect(r.ratio, `${accent.name} ${r.part}`).toBeGreaterThanOrEqual(4.5);
    await input(page).fill('@t');
    await expect(page.locator('.suggest-item.is-selected .sg-badge')).toBeVisible();
    for (const r of await worst()) expect(r.ratio, `${accent.name} ${r.part} (tags)`).toBeGreaterThanOrEqual(4.5);
    await closeOverlays(page);
  }
});

test('footer hints show whole or not at all', async ({ app: page }) => {
  await boot(page, 'light');
  await openMainNote(page);
  await openPalette(page, 'notes');
  await input(page).fill('field');
  const m = await page.evaluate(() => {
    const box = document.querySelector('.suggest-hints')!.getBoundingClientRect();
    return [...document.querySelectorAll('.suggest-hint')].map((h) => {
      const r = h.getBoundingClientRect();
      return { right: r.right <= box.right + 0.5, inLine: r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5 };
    });
  });
  // Each hint is entirely inside the visible line or entirely below it.
  for (const h of m) expect(h.inLine ? h.right : true).toBe(true);
  expect(m.some((h) => h.inLine)).toBe(true);
});
