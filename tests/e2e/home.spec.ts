import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';
import { pickTheme } from './skin_acceptance_support';

const FIELD = 'Fieldwork/Basalt transect.md';
const MAP = 'Maps/Moon inlet.md';
const TIDE = 'Records/Tide register.md';
const LONG = 'Fieldwork/Quarterly review of the estuary sediment sampling program and lessons learned.md';
const ROOT = 'Survey checklist.md';

async function bootHome(page: Page, options: {
  files?: Record<string, string>;
  settings?: Record<string, unknown>;
  saved?: boolean;
  recent?: readonly string[];
  bookmarks?: Record<string, unknown>[];
} = {}): Promise<void> {
  await page.route(`${ORIGIN}/__home_seed`, (route) => route.fulfill({ body: '<!doctype html><title>Home seed</title>', contentType: 'text/html' }));
  await page.goto(`${ORIGIN}/__home_seed`);
  await page.evaluate(async ({ files, settings, saved, recent, bookmarks }) => {
    const id = 'home-lantern-estuary';
    const root = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vaults', { create: true }))
      .getDirectoryHandle(id, { create: true });
    const write = async (path: string, value: string) => {
      const parts = path.split('/');
      const name = parts.pop()!;
      let dir = root;
      for (const folder of parts) dir = await dir.getDirectoryHandle(folder, { create: true });
      const writer = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writer.write(value);
      await writer.close();
    };
    for (const [path, value] of Object.entries(files ?? {})) await write(path, value);
    if (settings) await write('.tessera/settings.json', JSON.stringify(settings));
    if (bookmarks) await write('.tessera/bookmarks.json', JSON.stringify({ items: bookmarks }));
    if (saved || recent) {
      const file = Object.keys(files ?? {})[0];
      // Phone and desktop layouts keep separate files; the app reads the one for its layout.
      for (const name of ['workspace.json', 'workspace-mobile.json']) await write(`.tessera/${name}`, JSON.stringify({
        version: 1,
        main: { kind: 'group', id: 'main', tabs: saved ? ['note'] : [], active: saved ? 'note' : null },
        activeGroup: 'main',
        leaves: saved ? { note: { state: { type: 'markdown', file } } } : {},
        left: { open: true, width: 240, active: 'file-explorer' },
        right: { open: false, width: 240, active: null },
        recent: recent ?? [],
        recentTimes: Object.fromEntries((recent ?? []).map((path, i) => [path, Date.now() - (i + 1) * 60_000])),
      }));
    }
    localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id, name: 'Lantern Estuary', lastOpened: 0 }], lastOpenedId: id }));
  }, options);
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => !!window.__tessera);
}

const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const row = (page: Page, name: string, path: string) => section(page, name).locator(`.home-row[data-path="${path}"]`);
const activeFile = (page: Page) => page.evaluate(() => window.__tessera!.workspace.activeFile());

async function openHome(page: Page): Promise<void> {
  await page.evaluate(() => window.__tessera!.commands.execute('home:open'));
  await expect(page.getByRole('heading', { name: 'Lantern Estuary' })).toBeVisible();
}

async function closeActive(page: Page): Promise<void> {
  await page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.close());
}

async function expectLeaves(page: Page, types: string[]): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.leaves().map((leaf) => leaf.viewState().type))).toEqual(types);
}

async function openNarrowSplit(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => window.__tessera!.workspace.openView('empty', { target: 'split-right' }));
  const split = page.locator('.ws-main > .ws-split');
  await expect(split).toBeVisible();
  await split.evaluate((element) => {
    const workspace = window.__tessera!.workspace as import('@/ui/workspace/workspace').WorkspaceImpl;
    const children = [...element.querySelectorAll(':scope > .ws-split-child')];
    const width = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0);
    const chrome = children[0].getBoundingClientRect().width - element.querySelector('.home')!.getBoundingClientRect().width;
    const share = (420 + chrome) / width;
    workspace.resizeSplit(workspace.layout.root.id, [share, 1 - share]);
  });
  await expect.poll(() => page.locator('.home').evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(420);
}

async function screenshot(page: Page, name: string): Promise<void> {
  const directory = process.env.TESSERA_HOME_SCREENSHOTS;
  if (!directory) return;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.screenshot({ path: join(directory, `${name}.png`), animations: 'disabled' });
}

async function textContrast(page: Page): Promise<number> {
  return page.locator('.home :is(h1, h2, .home-date, .home-count, .home-action, .home-inline, .home-row-name, .home-row-detail, .home-row-time, .home-empty, .kc)').evaluateAll((elements) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgb = (color: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data;
    };
    const luminance = (color: Uint8ClampedArray) => [0.2126, 0.7152, 0.0722].reduce((result, weight, i) => {
      const channel = color[i] / 255;
      return result + weight * (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    }, 0);
    return Math.min(...elements.map((element) => {
      const fg = luminance(rgb(getComputedStyle(element).color));
      let bg = 1;
      for (let parent: Element | null = element; parent; parent = parent.parentElement) {
        const color = rgb(getComputedStyle(parent).backgroundColor);
        if (color[3] === 255) { bg = luminance(color); break; }
      }
      return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
    }));
  });
}

test('opens Home on an empty workspace and follows activity live', async ({ app: page, isMobile }) => {
  test.skip(!!isMobile, 'Shortcut hints, modifier clicks and Home beside a note in a split pane exist only in the desktop layout');
  await page.clock.install();
  await bootHome(page, { files: {
    [FIELD]: '---\ntitle: Basalt survey\n---\n# Fieldwork\n\n#site/basalt',
    [MAP]: '# Moon inlet\n\nA new chart.',
    [TIDE]: '# Tide register\n\n## High water\n\nA record.',
  }, settings: { files: { displayTitleSource: 'property' } } });
  await expect(page.getByRole('heading', { name: 'Lantern Estuary' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Quick actions' }).locator('.kc-seq').first()).toBeVisible();
  await expect(page.locator('.home-count')).toHaveText('3 notes · 2 tags');
  await expect(section(page, 'Getting started')).toBeVisible();
  await expect(row(page, 'Recently edited', FIELD)).toContainText('Basalt survey');
  const currentTime = await page.evaluate(() => Date.now());
  await page.clock.setSystemTime(currentTime - 2 * 60 * 60_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const editedTime = row(page, 'Recently edited', FIELD).locator('time');
  const editDate = await editedTime.evaluate((el: HTMLTimeElement) => new Date(el.dateTime).toLocaleDateString());
  await expect(editedTime).toHaveText(editDate);
  await page.clock.setSystemTime(currentTime);
  await expect(section(page, 'Getting started').locator('.home-step.is-done')).toHaveCount(2);
  await section(page, 'Getting started').getByRole('button', { name: 'How linking works' }).click();
  await expect(page.getByRole('dialog', { name: 'Link two notes' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__tessera!.settings.set('periodicNotes', { daily: { enabled: false } }));
  await expect(page.getByRole('navigation', { name: 'Quick actions' }).getByRole('button', { name: /daily note/ })).toHaveCount(0);
  await page.evaluate(() => {
    const settings = window.__tessera!.settings;
    settings.set('features', 'bookmarks', false);
    settings.set('features', 'random-note', false);
  });
  await expect(section(page, 'Bookmarks')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Random note', exact: true })).toHaveCount(0);
  await page.evaluate(() => {
    const settings = window.__tessera!.settings;
    settings.set('features', 'bookmarks', true);
    settings.set('features', 'random-note', true);
  });
  await expect(page.getByRole('button', { name: 'Random note', exact: true })).toBeVisible();
  await expect(section(page, 'Bookmarks').locator('.home-empty')).toBeVisible();
  await row(page, 'Recently edited', FIELD).click();
  await expect.poll(() => activeFile(page)).toBe(FIELD);
  await page.evaluate(async () => { await window.__tessera!.commands.execute('bookmarks:bookmark-current-file'); });
  // The re-enabled feature loads lazily, so the command can finish after execute() resolves.
  await expect(page.getByText('Bookmarked', { exact: true })).toBeVisible();
  await closeActive(page);
  await expect(row(page, 'Bookmarks', FIELD)).toBeVisible();
  const recent = row(page, 'Recent', FIELD);
  await expect(recent).toContainText('Basalt survey');
  await expect(recent.locator('time')).toBeVisible();
  await expect(row(page, 'Recently edited', FIELD)).toHaveCount(0);
  await expect(section(page, 'Getting started')).toBeVisible();

  await recent.focus();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Bookmarks', FIELD)).toBeFocused();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByText('Open in new tab', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await recent.press('Enter');
  await expect.poll(() => activeFile(page)).toBe(FIELD);
  await closeActive(page);

  const mod = await page.evaluate(() => window.__tessera!.commands.os === 'mac' ? 'Meta' : 'Control');
  await row(page, 'Recently edited', MAP).click({ modifiers: [mod] });
  await expect.poll(() => activeFile(page)).toBe(MAP);
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.leaves().length)).toBe(2);
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const home = document.querySelector<HTMLElement>('.home');
      if (!home) return;
      home.dataset.firstRenderHasActivity = String(!!home.querySelector('.home-count')?.textContent?.includes('3 notes'));
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await openHome(page);
  await expect(page.locator('.home')).toHaveAttribute('data-first-render-has-activity', 'true');
  await row(page, 'Recently edited', TIDE).press(`${mod}+Alt+Enter`);
  await expect.poll(() => activeFile(page)).toBe(TIDE);
  await expect(page.locator('.ws-group')).toHaveCount(2);
  const splitTime = row(page, 'Recent', TIDE).locator('time');
  await expect(splitTime).toHaveText('Just now');
  await page.clock.fastForward(61_000);
  await expect(splitTime).toContainText('ago');
  expect(await activeFile(page)).toBe(TIDE);

  const moved = 'Fieldwork/Basalt marker.md';
  await page.evaluate(async ([from, to]) => window.__tessera!.files.rename(from, to), [FIELD, moved] as const);
  await expect(row(page, 'Recent', FIELD)).toHaveCount(0);
  await expect(row(page, 'Recent', moved)).toBeVisible();
  await expect(row(page, 'Bookmarks', moved)).toBeVisible();
  await row(page, 'Bookmarks', moved).click({ button: 'right' });
  await page.getByText('Remove bookmark', { exact: true }).click();
  await expect(row(page, 'Bookmarks', moved)).toHaveCount(0);
  await page.evaluate((path) => window.__tessera!.vault.delete(path, 'permanent'), moved);
  await expect(row(page, 'Recent', moved)).toHaveCount(0);
  await expect(row(page, 'Bookmarks', moved)).toHaveCount(0);
  await expect(page.locator('.home-count')).toHaveText('2 notes');
});

test('restores a saved note and can leave the workspace blank', async ({ app: page, isMobile }) => {
  await bootHome(page, { files: { [FIELD]: '# Fieldwork' }, saved: true });
  await expect.poll(() => activeFile(page)).toBe(FIELD);
  await expectLeaves(page, ['markdown']);
  await closeActive(page);
  await expect(page.locator('.home')).toBeVisible();
  const autoHome = await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.id);
  await closeActive(page);
  await expectLeaves(page, ['home']);
  expect(await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.id)).toBe(autoHome);
  await section(page, 'Getting started').getByRole('button', { name: 'Dismiss' }).click();
  await expect(section(page, 'Getting started')).toHaveCount(0);

  await page.evaluate(() => window.__tessera!.ui.openSettings('general'));
  await page.getByRole('combobox', { name: 'Empty workspace' }).selectOption('none');
  await page.keyboard.press('Escape');
  await expectLeaves(page, []);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.settings.flush();
    await (app.workspace as { flush?: () => Promise<void> }).flush?.();
  });
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera);
  await expectLeaves(page, []);

  // Phones have no ribbon; their Menu sheet carries the ribbon actions.
  if (isMobile) await page.getByRole('button', { name: 'Menu', exact: true }).click();
  await page.getByRole('button', { name: 'Open home', exact: true }).click();
  await expect(page.locator('.home')).toBeVisible();
  await expect(section(page, 'Getting started')).toHaveCount(0);
  await closeActive(page);
  await expectLeaves(page, []);

  await page.evaluate(() => window.__tessera!.ui.openSettings('general'));
  await page.getByRole('combobox', { name: 'Empty workspace' }).selectOption('home');
  await page.keyboard.press('Escape');
  await expectLeaves(page, ['home']);
  await expect(page.locator('.home')).toBeVisible();
});

test('shows recent notes and bookmarks while the index waits and after it fails', async ({ app: page }) => {
  await page.addInitScript(() => {
    let app: typeof window.__tessera;
    Object.defineProperty(window, '__tessera', {
      configurable: true,
      get: () => app,
      set: (value: NonNullable<typeof app>) => {
        app = value;
        value.fs.readTextMany = () => new Promise((_, reject) => {
          document.documentElement.dataset.indexWaiting = 'true';
          window.addEventListener('home-test-index-failed', () => reject(new Error('Synthetic index failure')), { once: true });
        });
      },
    });
  });
  await bootHome(page, {
    files: Object.fromEntries([FIELD, MAP, TIDE, ROOT, LONG, 'Shoal.md'].map((path) => [path, '# Fictional survey'])),
    recent: [FIELD],
    bookmarks: [{ id: 'map', type: 'file', path: MAP }],
  });
  await expect(page.locator('html')).toHaveAttribute('data-index-waiting', 'true');
  await expect(row(page, 'Recent', FIELD)).toBeVisible();
  await expect(row(page, 'Bookmarks', MAP)).toBeVisible();
  await expect(section(page, 'Recently edited')).toContainText('Finding recent edits');
  const recentBox = await section(page, 'Recent').boundingBox();
  const bookmarksBox = await section(page, 'Bookmarks').boundingBox();
  await page.evaluate(() => window.dispatchEvent(new Event('home-test-index-failed')));
  await expect(section(page, 'Recently edited')).toContainText('Recent edits are unavailable.');
  expect(await section(page, 'Recent').boundingBox()).toEqual(recentBox);
  expect(await section(page, 'Bookmarks').boundingBox()).toEqual(bookmarksBox);
});

test('reflows at narrow pane widths and uses Mosaic folder colors', async ({ app: page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const edited = ['Lamp inventory', 'Waterline sketches', 'Low water marks', 'Silt samples', 'Channel markers', 'Evening light', 'Phragmites survey'];
  const recents = [
    'Fieldwork/Basalt transect.md', 'Maps/Moon inlet.md', 'Records/Tide register.md',
    LONG, 'Maps/East bank.md', 'Records/Survey schedule.md',
    ROOT, 'Records/Weather window.md', 'Maps/Reed crossing.md',
  ];
  const files = Object.fromEntries(
    [...recents, ...edited.map((name, i) => `${['Fieldwork', 'Maps', 'Records'][i % 3]}/${name}.md`)]
      .map((path) => [path, '# Survey notes\n\n## High water\n\nFictional measurements. #estuary']),
  );
  await bootHome(page, { files, recent: recents, settings: { appearance: { themeName: 'builtin:mosaic', theme: 'light' } }, bookmarks: [
    { id: 'fieldwork', type: 'folder', path: 'Fieldwork' },
    { id: 'tide', type: 'file', path: TIDE, subpath: '#High water' },
    { id: 'search', type: 'search', query: 'tag:#estuary', title: 'Estuary observations' },
  ] });
  await expect(section(page, 'Recent').locator('.home-row')).toHaveCount(9);
  await expect(section(page, 'Bookmarks').locator('.home-row')).toHaveCount(3);
  await expect(row(page, 'Recent', FIELD)).toHaveAttribute('data-glaze', /[1-9]/);
  await expect(row(page, 'Recent', ROOT).locator('.home-row-icon svg')).toHaveCount(0);
  await expect(row(page, 'Recent', LONG).locator('.fx-name-tail')).toContainText('learned');
  const columns = () => page.locator('.home-grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  await expect(section(page, 'Recent').locator('.home-row[tabindex="0"]')).toHaveCount(1);
  await row(page, 'Recent', FIELD).press('End');
  await expect(row(page, 'Recent', recents.at(-1)!)).toBeFocused();
  await expect(row(page, 'Recent', recents.at(-1)!)).toHaveAttribute('tabindex', '0');
  await page.keyboard.press('Home');
  await expect(row(page, 'Recent', FIELD)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(row(page, 'Bookmarks', 'Fieldwork')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(row(page, 'Recent', FIELD)).toBeFocused();
  await page.getByRole('heading', { name: 'Lantern Estuary' }).click();
  for (const scheme of ['light', 'dark'] as const) {
    await page.evaluate((value) => window.__tessera!.settings.set('appearance', 'theme', value), scheme);
    await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
    const newNote = page.getByRole('navigation', { name: 'Quick actions' }).getByRole('button', { name: 'New note', exact: true });
    const actionFill = () => newNote.evaluate((element) => getComputedStyle(element).backgroundColor);
    const restingFill = await actionFill();
    await newNote.hover();
    await expect.poll(actionFill).not.toBe(restingFill);
    await page.mouse.move(0, 0);
    for (const [width, height] of [[1440, 900], [900, 700]]) {
      await page.setViewportSize({ width, height });
      await expect.poll(columns).toBe(width === 1440 ? 2 : 1);
      const overflow = await page.locator('.home').evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(overflow).toBe(false);
      await expect.poll(() => textContrast(page), { message: `Mosaic ${scheme}` }).toBeGreaterThanOrEqual(4.5);
      await screenshot(page, `populated-mosaic-${scheme}-${width}x${height}`);
    }
    await openNarrowSplit(page);
    await expect(newNote.locator('.kc-seq')).toBeHidden();
    await expect(newNote).toHaveAttribute('title', /New note \(.+\)/);
    await row(page, 'Recent', FIELD).press('ArrowRight');
    await expect(row(page, 'Recent', FIELD)).toBeFocused();
    await page.getByRole('heading', { name: 'Lantern Estuary' }).click();
    await screenshot(page, `populated-mosaic-${scheme}-420-split`);
    await page.evaluate(() => window.__tessera!.workspace.leaves().find((leaf) => leaf.viewState().type === 'empty')!.close());
  }
  for (const theme of ['', 'builtin:editorial', 'builtin:instrument'] as const) {
    await pickTheme(page, theme);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate((value) => window.__tessera!.settings.set('appearance', 'theme', value), scheme);
      await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
      await expect.poll(() => textContrast(page), { message: `${theme || 'Default'} ${scheme}` }).toBeGreaterThanOrEqual(4.5);
      expect(await page.locator('.home').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  }
  await row(page, 'Bookmarks', 'Fieldwork').click();
  await expect(page.locator('.fx-row[data-path="Fieldwork"]')).toHaveAttribute('aria-selected', 'true');
  await page.locator('.fx-row[data-path="Maps"]').click();
  await section(page, 'Bookmarks').getByRole('button', { name: 'Add bookmark' }).click();
  await page.getByText('Bookmark Maps', { exact: true }).click();
  await expect(row(page, 'Bookmarks', 'Maps')).toBeVisible();
  await section(page, 'Bookmarks').getByRole('button', { name: /Estuary observations/ }).click();
  await expect(page.getByPlaceholder('Search', { exact: true })).toHaveValue('tag:#estuary');
  await row(page, 'Bookmarks', TIDE).click();
  await expect.poll(() => activeFile(page)).toBe(TIDE);
});

test('keeps onboarding in reach before and after the first note', async ({ app: page }) => {
  test.setTimeout(60_000);
  await bootHome(page, { settings: { appearance: { themeName: 'builtin:mosaic', theme: 'light' } } });
  const actions = page.getByRole('navigation', { name: 'Quick actions' });
  const onboarding = section(page, 'Getting started');
  const linkNotes = onboarding.getByRole('button', { name: 'How linking works' });
  const step = (id: string) => onboarding.locator(`.home-step[data-step="${id}"]`);
  await expect(onboarding).toBeVisible();
  await expect(section(page, 'Recent')).toHaveCount(0);
  await expect(section(page, 'Recently edited')).toHaveCount(0);
  await expect(actions.getByRole('button', { name: /^(Open|Random) note$/ })).toHaveCount(0);
  await expect(onboarding.getByRole('button', { name: 'Create a note' })).toHaveCount(0);
  await expect(section(page, 'Bookmarks')).toHaveCount(0);
  await expect(onboarding.locator('.home-step')).toHaveCount(3);
  await expect(onboarding.locator('.home-step.is-done')).toHaveCount(0);
  const newNote = actions.getByRole('button', { name: 'New note', exact: true });
  await expect(newNote).toHaveClass(/is-primary/);
  const gridLeft = async (selector: string) => page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().left);
  const gridRight = async (selector: string) => page.locator(selector).first().evaluate((el) => el.getBoundingClientRect().right);
  for (const width of [420, 900, 1440]) {
    await page.setViewportSize({ width, height: 700 });
    await expect.poll(() => gridLeft('.home-steps')).toBeCloseTo(0, -9);
    expect(await gridLeft('.home-steps')).toBeCloseTo(await gridLeft('.home-header .home-actions'), 0);
    expect(await gridRight('.home-steps')).toBeCloseTo(await gridRight('.home-header .home-actions'), 0);
  }

  for (const phase of ['empty', 'first-note']) {
    if (phase === 'first-note') {
      await actions.getByRole('button', { name: 'New note', exact: true }).click();
      await expect.poll(() => activeFile(page)).toBe('Untitled.md');
      await openHome(page);
      await expect(row(page, 'Recent', 'Untitled.md')).toBeVisible();
      await expect(section(page, 'Recently edited')).toHaveCount(0);
      await expect(linkNotes).toBeVisible();
      await expect(actions.getByRole('button', { name: 'Open note', exact: true })).toBeVisible();
      await expect(actions.getByRole('button', { name: 'Random note', exact: true })).toHaveCount(0);
      await expect(step('first-note')).toHaveClass(/is-done/);
      await expect(step('second-note')).not.toHaveClass(/is-done/);
      await expect(step('second-note')).toContainText('Rename "Untitled"');
      await expect(section(page, 'Bookmarks').locator('.home-empty')).toBeVisible();
      await linkNotes.click();
      await expect(page.getByRole('dialog', { name: 'Link two notes' })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate((value) => window.__tessera!.settings.set('appearance', 'theme', value), scheme);
      await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
      for (const [width, height] of [[1440, 900], [900, 700]]) {
        await page.setViewportSize({ width, height });
        await expect.poll(() => textContrast(page)).toBeGreaterThanOrEqual(4.5);
        await screenshot(page, `${phase}-mosaic-${scheme}-${width}x${height}`);
      }
      await openNarrowSplit(page);
      await expect(linkNotes).toBeVisible();
      await screenshot(page, `${phase}-mosaic-${scheme}-420-split`);
      await page.evaluate(() => window.__tessera!.workspace.leaves().find((leaf) => leaf.viewState().type === 'empty')!.close());
    }
  }
});
