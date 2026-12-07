import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';
import { pickTheme } from './skin_acceptance_support';

const FIELD = 'Fieldwork/Basalt transect.md';
const MAP = 'Maps/Moon inlet.md';
const TIDE = 'Records/Tide register.md';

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
      await write('.tessera/workspace.json', JSON.stringify({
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

async function textContrast(page: Page): Promise<number> {
  return page.locator('.home :is(h1, h2, .home-date, .home-count, .home-action, .home-inline, .home-row-name, .home-row-detail, .home-row-time, .kc)').evaluateAll((elements) => {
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

test('opens Home on an empty workspace and follows activity live', async ({ app: page }) => {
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
  await section(page, 'Getting started').getByRole('button', { name: 'Link two notes' }).click();
  await expect(page.getByRole('dialog', { name: 'Link two notes' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.__tessera!.settings.set('periodicNotes', { daily: { enabled: false } }));
  await expect(page.getByRole('navigation', { name: 'Quick actions' }).getByRole('button', { name: /daily note/ })).toHaveCount(0);

  await row(page, 'Recently edited', FIELD).focus();
  await section(page, 'Pinned').getByRole('button', { name: 'Pin item' }).click();
  await page.getByText('Pin Basalt survey', { exact: true }).click();
  await expect(row(page, 'Pinned', FIELD)).toBeVisible();

  await row(page, 'Recently edited', FIELD).click();
  await expect.poll(() => activeFile(page)).toBe(FIELD);
  await closeActive(page);
  const recent = row(page, 'Recent', FIELD);
  await expect(recent).toContainText('Basalt survey');
  await expect(recent.locator('time')).toBeVisible();
  await expect(row(page, 'Recently edited', FIELD)).toHaveCount(0);
  await expect(section(page, 'Getting started')).toHaveCount(0);

  await recent.focus();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, 'Pinned', FIELD)).toBeFocused();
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
  await openHome(page);
  await row(page, 'Recently edited', TIDE).press(`${mod}+Alt+Enter`);
  await expect.poll(() => activeFile(page)).toBe(TIDE);
  await expect(page.locator('.ws-group')).toHaveCount(2);
  await expect(row(page, 'Recent', TIDE)).toBeVisible();

  const moved = 'Fieldwork/Basalt marker.md';
  await page.evaluate(async ([from, to]) => window.__tessera!.files.rename(from, to), [FIELD, moved] as const);
  await expect(row(page, 'Recent', FIELD)).toHaveCount(0);
  await expect(row(page, 'Recent', moved)).toBeVisible();
  await expect(row(page, 'Pinned', moved)).toBeVisible();
  await page.evaluate((path) => window.__tessera!.vault.delete(path, 'permanent'), moved);
  await expect(row(page, 'Recent', moved)).toHaveCount(0);
  await expect(row(page, 'Pinned', moved)).toHaveCount(0);
  await expect(page.locator('.home-count')).toHaveText('2 notes');
});

test('restores a saved note and can leave the workspace blank', async ({ app: page }) => {
  await bootHome(page, { files: { [FIELD]: '# Fieldwork' }, saved: true });
  await expect.poll(() => activeFile(page)).toBe(FIELD);
  await expect(page.locator('.home')).toHaveCount(0);
  await closeActive(page);
  await expect(page.locator('.home')).toBeVisible();
  await section(page, 'Getting started').getByRole('button', { name: 'Dismiss' }).click();
  await expect(section(page, 'Getting started')).toHaveCount(0);

  await page.evaluate(() => window.__tessera!.ui.openSettings('general'));
  await page.getByRole('combobox', { name: 'Empty workspace' }).selectOption('none');
  await page.keyboard.press('Escape');
  await expect(page.locator('.home')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.leaves().length)).toBe(0);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.settings.flush();
    await (app.workspace as { flush?: () => Promise<void> }).flush?.();
  });
  await page.reload();
  await page.waitForFunction(() => !!window.__tessera);
  await expect(page.locator('.home')).toHaveCount(0);

  await page.getByRole('button', { name: 'Open home', exact: true }).click();
  await expect(page.locator('.home')).toBeVisible();
  await expect(section(page, 'Getting started')).toHaveCount(0);
  await closeActive(page);
  await expect(page.locator('.home')).toHaveCount(0);
});

test('reflows at narrow pane widths and uses Mosaic folder colors', async ({ app: page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const edited = ['Lamp inventory', 'Waterline sketches', 'Low water marks', 'Silt samples', 'Channel markers', 'Evening light', 'Phragmites survey'];
  const recents = [
    'Fieldwork/Basalt transect.md', 'Maps/Moon inlet.md', 'Records/Tide register.md',
    'Fieldwork/Quiet cove.md', 'Maps/East bank.md', 'Records/Survey schedule.md',
    'Fieldwork/Amber channel.md', 'Records/Weather window.md', 'Maps/Reed crossing.md',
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
  await expect(section(page, 'Pinned').locator('.home-row')).toHaveCount(3);
  await expect(row(page, 'Recent', FIELD)).toHaveAttribute('data-glaze', /[1-9]/);
  const columns = () => page.locator('.home-grid').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
  const screenshots = process.env.TESSERA_HOME_SCREENSHOTS;
  for (const scheme of ['light', 'dark'] as const) {
    await page.evaluate((value) => window.__tessera!.settings.set('appearance', 'theme', value), scheme);
    await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
    for (const [width, height] of [[1440, 900], [900, 700]]) {
      await page.setViewportSize({ width, height });
      await expect.poll(columns).toBe(width === 1440 ? 2 : 1);
      const overflow = await page.locator('.home').evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(overflow).toBe(false);
      await expect.poll(() => textContrast(page), { message: `Mosaic ${scheme}` }).toBeGreaterThanOrEqual(4.5);
      if (screenshots) {
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await page.screenshot({ path: join(screenshots, `mosaic-${scheme}-${width}x${height}.png`), animations: 'disabled' });
      }
    }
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
  await row(page, 'Pinned', 'Fieldwork').click();
  await expect(page.locator('.fx-row[data-path="Fieldwork"]')).toHaveAttribute('aria-selected', 'true');
  await page.locator('.fx-row[data-path="Maps"]').click();
  await section(page, 'Pinned').getByRole('button', { name: 'Pin item' }).click();
  await page.getByText('Pin Maps', { exact: true }).click();
  await expect(row(page, 'Pinned', 'Maps')).toBeVisible();
  await section(page, 'Pinned').getByRole('button', { name: /Estuary observations/ }).click();
  await expect(page.getByPlaceholder('Search', { exact: true })).toHaveValue('tag:#estuary');
  await row(page, 'Pinned', TIDE).click();
  await expect.poll(() => activeFile(page)).toBe(TIDE);
});
