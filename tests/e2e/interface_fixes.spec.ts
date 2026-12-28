import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './harness';
import { boot, pickTheme } from './skin_acceptance_support';
import { artifactName } from './artifact_name';

const SKINS = ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const;
const PATH = 'Interface survey.md';
const NOTE = '---\ntags: [shore, water, sand, rock, kelp, moon, pool, tide]\nsite: ' + 'A long invented location along the northern shore. '.repeat(8) + '\nstatus: observing\n---\n\n## Heading above selection\n\nSelected words in a paragraph.\n\n[[Target]]\n\n```ts\nconst depth = 12;\n```\n\n| Name | Description |\n| --- | --- |\n| Small | ' + 'A long description that wraps across several lines in a narrow column and makes the neighboring short cell much taller than its contents. '.repeat(3) + '|\n';

async function select(page: Page, text: string) {
  await page.evaluate((text) => {
    const view = window.__tessera!.workspace.activeEditor()!.cm;
    const from = view.state.doc.toString().indexOf(text);
    view.dispatch({ selection: { anchor: from, head: from + text.length }, scrollIntoView: true });
    view.focus();
  }, text);
}

async function start(page: Page, mode = 'visual', skin: typeof SKINS[number] = '') {
  page.setDefaultTimeout(10_000);
  await boot(page, 'light');
  if (skin) await pickTheme(page, skin);
  await page.evaluate(async ({ path, text, mode }) => {
    const app = window.__tessera!;
    app.settings.set('editor', 'properties', 'visible');
    app.workspace.toggleSidebar('right', false);
    await app.vault.create(path, text);
    await app.workspace.openFile(path, { state: { mode } });
  }, { path: PATH, text: NOTE, mode });
  await expect(page.locator('.lp-properties')).toBeVisible();
  if (mode === 'visual') await expect(page.locator('.is-visual-mode')).toHaveAttribute('data-visual-ready', 'true');
}

for (const skin of SKINS) test(`${skin || 'default'}: visual controls and properties fit in light and dark`, async ({ app: page }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1000, height: 800 });
  await start(page, 'visual', skin);
  for (const scheme of ['light', 'dark'] as const) {
    await page.evaluate((scheme) => window.__tessera!.settings.set('appearance', 'theme', scheme), scheme);
    await select(page, 'Selected words');
    const toolbar = page.getByRole('toolbar', { name: 'Text formatting' });
    await expect(toolbar).toBeVisible();
    await expect(async () => {
      const boxes = await page.evaluate(() => {
        const view = window.__tessera!.workspace.activeEditor()!.cm;
        const selection = view.state.selection.main;
        const rect = document.querySelector('.ve-toolbar')!.getBoundingClientRect();
        const heading = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent?.includes('Heading above'))!.getBoundingClientRect();
        const toolbar = document.querySelector<HTMLElement>('.ve-toolbar')!;
        return { toolbar: rect.toJSON(), heading: heading.toJSON(), first: view.coordsAtPos(selection.from)!, last: view.coordsAtPos(selection.to, -1)!, gap: getComputedStyle(toolbar).getPropertyValue('--ve-toolbar-gap'), style: toolbar.style.cssText, scale: view.scaleY };
      });
      expect(boxes.toolbar.top >= boxes.last.bottom + 6 || boxes.toolbar.bottom <= boxes.first.top - 6, JSON.stringify(boxes)).toBe(true);
      expect(boxes.toolbar.top >= boxes.heading.bottom || boxes.toolbar.bottom <= boxes.heading.top, JSON.stringify(boxes)).toBe(true);
    }).toPass({ timeout: 2000 });
    for (const button of await toolbar.getByRole('button').all()) {
      const label = await button.getAttribute('aria-label');
      await button.hover();
      await expect(page.getByRole('tooltip')).toContainText(label!, { timeout: 900 });
      if (label === 'Bold') await expect(page.getByRole('tooltip')).toContainText(/B/);
    }
    await page.mouse.move(0, 0);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.keyboard.press('Alt+F10');
    await expect(toolbar.getByRole('button', { name: 'Bold', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.cm-content')).toBeFocused();

    await select(page, 'Target');
    await page.keyboard.press('ControlOrMeta+k');
    const dialog = page.getByRole('dialog', { name: 'Edit link' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue('');
    await expect(dialog.getByRole('textbox', { name: 'Text', exact: true })).toHaveAttribute('placeholder', 'Target');
    await dialog.getByRole('button', { name: 'Apply', exact: true }).click();
    expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.getValue())).toContain('[[Target]]');

    const edit = page.getByRole('button', { name: 'Edit code', exact: true });
    await edit.scrollIntoViewIfNeeded();
    const buttonStyle = await edit.evaluate((el) => ({ border: parseFloat(getComputedStyle(el).borderTopWidth), height: el.getBoundingClientRect().height }));
    expect(buttonStyle.border).toBeGreaterThan(0);
    expect(buttonStyle.height).toBeGreaterThanOrEqual(28);
    await edit.click();
    await expect(page.getByRole('dialog', { name: 'Edit code' })).toBeVisible();
    await page.keyboard.press('Escape');

    const firstCell = page.locator('.lp-cell[data-row="0"][data-col="0"]');
    await firstCell.click();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(firstCell).toHaveAttribute('aria-selected', 'true');
    const cells = await firstCell.evaluate((el) => {
      const td = el.parentElement!;
      return { height: td.getBoundingClientRect().height, short: el.getBoundingClientRect().height, shadow: getComputedStyle(td).boxShadow, color: getComputedStyle(td).backgroundColor, other: getComputedStyle(td.nextElementSibling!).backgroundColor };
    });
    expect(cells.height).toBeGreaterThan(cells.short + 30);
    expect(cells.shadow).not.toBe('none');
    expect(cells.color).toBe(cells.other);

    const header = page.locator('.lp-properties .pp-header');
    await header.scrollIntoViewIfNeeded();
    const width = (await header.boundingBox())!.width;
    await header.click();
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    expect((await header.boundingBox())!.width).toBeCloseTo(width, 0);
    const rest = page.locator('.pp-summary-rest');
    await expect(rest).toBeVisible();
    expect(await rest.evaluate((el) => el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right)).toBe(true);
    await header.click();
    await expect(header).toHaveAttribute('aria-expanded', 'true');
    for (const width of [1100, 1000]) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.locator('.pp-text-field[data-overflow]')).toBeVisible();
      expect(await page.locator('.pp-row').evaluateAll((rows) => rows.every((row) => row.scrollWidth <= row.clientWidth + 1))).toBe(true);
      expect(await page.locator('.pp-text-field[data-overflow] input').evaluate((el) => getComputedStyle(el).maskImage)).not.toBe('none');
    }
    await page.evaluate(() => {
      const app = window.__tessera!;
      app.settings.set('editor', 'properties', 'collapsed');
      app.settings.setData('properties-document-state', { notes: {}, order: [] });
    });
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.lp-properties .pp-summary')).toBeVisible();
    await header.click();
    await expect(header).toHaveAttribute('aria-expanded', 'true');
    await page.evaluate(() => window.__tessera!.settings.set('editor', 'properties', 'visible'));
    await page.locator('.lp-properties .pp').evaluate(async (el) => {
      void el.getBoundingClientRect();
      await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})));
    });
    await select(page, 'Selected words');
    await page.mouse.move(0, 0);
    await page.screenshot({ path: info.outputPath(artifactName(`interface-${scheme}.png`)) });
  }
});

test('Editorial properties keep their position during open and reload', async ({ app: page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await start(page, 'live', 'builtin:editorial');
  const path = 'Lantern Shoal coastal observation survey.md';
  await page.evaluate(async ({ path, text }) => { await window.__tessera!.vault.create(path, text); }, { path, text: NOTE });
  const record = () => {
    const w = window as unknown as { propertyFrames: number[] };
    w.propertyFrames = [];
    let remaining = 120;
    const sample = () => {
      const title = document.querySelector('.lp-inline-title');
      const props = document.querySelector('.lp-properties');
      if (title?.textContent === 'Lantern Shoal coastal observation survey' && props) w.propertyFrames.push(props.getBoundingClientRect().top);
      if (--remaining) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  };
  await page.evaluate(record);
  await page.evaluate((path) => window.__tessera!.workspace.openFile(path, { state: { mode: 'live' } }), path);
  const stable = async () => {
    await expect.poll(() => page.evaluate(() => (window as unknown as { propertyFrames: number[] }).propertyFrames.length)).toBeGreaterThan(25);
    const frames = await page.evaluate(() => (window as unknown as { propertyFrames: number[] }).propertyFrames);
    expect(Math.max(...frames) - Math.min(...frames), JSON.stringify(frames)).toBeLessThanOrEqual(1);
    await expect(page.locator('.pp-text-field[data-overflow]')).toBeVisible();
    expect(await page.locator('.pp-row').evaluateAll((rows) => rows.every((row) => row.scrollWidth <= row.clientWidth + 1))).toBe(true);
  };
  await stable();
  // The layout save is debounced, and its write on pagehide does not finish before a reload.
  await page.evaluate(() => (window.__tessera!.workspace as unknown as { flush(): Promise<void> }).flush());
  await page.addInitScript(record);
  await page.reload();
  await stable();
});

test('Editorial search uses full-width context and stacked paths at 260 px', async ({ app: page }) => {
  await start(page, 'live', 'builtin:editorial');
  await page.evaluate(() => {
    const app = window.__tessera!;
    (app.workspace as unknown as { setSidebarWidth(side: string, width: number): void }).setSidebarWidth('left', 260);
    app.workspace.revealPane('search');
  });
  await page.locator('.sr-input-field').fill('salinity');
  await expect(page.locator('.sr.is-concordance-narrow .sr-match').first()).toBeVisible();
  const geometry = await page.locator('.sr-match').first().evaluate((row) => {
    const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
    return { pre: box('.sr-snip-pre').toJSON(), hit: box('.sr-snip-hit').toJSON(), post: box('.sr-snip-post').toJSON(), row: row.getBoundingClientRect().toJSON() };
  });
  expect(geometry.post.width).toBeGreaterThan(170);
  expect(geometry.post.top).toBeGreaterThanOrEqual(geometry.hit.bottom - 1);
  expect(geometry.row.bottom).toBeGreaterThanOrEqual(geometry.post.bottom);
  const label = await page.locator('.sr-file .ps-file-label').first().evaluate((el) => ({ name: el.querySelector('.ps-file-name')!.getBoundingClientRect().toJSON(), dir: el.querySelector('.ps-file-dir')!.getBoundingClientRect().toJSON() }));
  expect(label.dir.top).toBeGreaterThanOrEqual(label.name.bottom - 1);
  expect(label.name.width).toBeGreaterThan(180);
});

test('Editorial settings controls and database titles use their skin fonts', async ({ app: page }) => {
  await start(page, 'live', 'builtin:editorial');
  const headingFont = await page.locator('.lp-header .lp-inline-title').evaluate((el) => getComputedStyle(el).fontFamily);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.vault.create('Survey database.base', 'views:\n  - type: table\n    name: Survey\n');
    await app.workspace.openFile('Survey database.base');
  });
  await expect(page.locator('.db-title').first()).toBeVisible();
  expect(await page.locator('.db-title').first().evaluate((el) => getComputedStyle(el).fontFamily)).toBe(headingFont);
  await page.evaluate(() => window.__tessera!.ui.openSettings('templates'));
  await expect(page.getByRole('button', { name: 'Add folder rule' })).toBeVisible();
  const font = await page.locator('.settings-tab .text-input').first().evaluate((el) => getComputedStyle(el).fontFamily);
  expect(await page.getByRole('button', { name: 'Add folder rule' }).evaluate((el) => getComputedStyle(el).fontFamily)).toBe(font);
  expect(await page.getByRole('button', { name: 'Choose vault default template' }).evaluate((el) => getComputedStyle(el).fontFamily)).toBe(font);
});

for (const skin of SKINS) test(`${skin || 'default'}: pointer focus clears the explorer keyboard ring`, async ({ app: page, isMobile }) => {
  await start(page, 'live', skin);
  // The phone layout keeps the explorer in a closed drawer.
  if (isMobile) await page.evaluate(() => window.__tessera!.workspace.revealPane('file-explorer'));
  const tree = page.getByRole('tree', { name: 'Files' });
  await tree.focus();
  await page.keyboard.press('ArrowDown');
  const row = tree.locator('.fx-row.is-focused:not(.is-sticky)');
  await expect(row).toBeVisible();
  expect(await row.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
  await tree.locator('.fx-row.is-folder').first().click();
  await page.mouse.move(0, 0);
  expect(await tree.locator('.fx-row.is-focused:not(.is-sticky)').evaluate((el) => getComputedStyle(el).boxShadow)).toBe('none');
});

test('history branch chips fit beside the author in a narrow commit column', async ({ app: page }) => {
  await page.setViewportSize({ width: 1040, height: 800 });
  await start(page, 'live', 'builtin:editorial');
  // Git runs only in Electron; this fixture exercises its actual stylesheet in the browser.
  await page.addStyleTag({ content: readFileSync(join(process.cwd(), 'src/features/git/history.css'), 'utf8') });
  await page.evaluate(() => {
    const root = document.createElement('div');
    root.className = 'gh-root';
    root.style.cssText = 'position:fixed;top:100px;left:400px;width:360px;height:80px;z-index:100';
    root.innerHTML = '<div class="gh-row"><div class="gh-row-main"><div class="gh-row-line"><span class="gh-chips"><span class="gh-chip gh-chip-head">HEAD</span><span class="gh-chip gh-chip-local">main</span><span class="gh-chip gh-chip-remote">origin/a-long-invented-branch</span></span><span class="gh-subject">Record shoreline observations</span></div></div><span class="gh-author">Ada Example</span><span class="gh-date">2 hours ago</span></div>';
    document.body.append(root);
  });
  await expect(page.locator('.gh-chip-local').first()).toBeVisible();
  const row = page.locator('.gh-row').first();
  const boxes = await row.evaluate((el) => {
    const box = (s: string) => el.querySelector(s)!.getBoundingClientRect().toJSON();
    return { chips: box('.gh-chips'), author: box('.gh-author'), main: box('.gh-row-main') };
  });
  expect(boxes.chips.right).toBeLessThanOrEqual(boxes.main.right);
  expect(boxes.chips.right).toBeLessThanOrEqual(boxes.author.left);
  await row.evaluate((el) => {
    el.classList.add('is-detailed');
    const author = el.querySelector('.gh-author')!;
    const meta = document.createElement('div');
    meta.className = 'gh-row-meta';
    meta.textContent = author.textContent;
    author.remove();
    el.querySelector('.gh-row-main')!.append(meta);
  });
  const detailed = await row.evaluate((el) => ({ chips: el.querySelector('.gh-chips')!.getBoundingClientRect().toJSON(), author: el.querySelector('.gh-row-meta')!.getBoundingClientRect().toJSON() }));
  expect(detailed.chips.bottom).toBeLessThanOrEqual(detailed.author.top);
});
