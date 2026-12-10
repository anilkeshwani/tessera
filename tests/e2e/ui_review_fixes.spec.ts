import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect, test } from './harness';
import { boot, closeOverlays, openMainNote, pickTheme, settle } from './skin_acceptance_support';
import { artifactName } from './artifact_name';

const NOTE = 'Review/Record 02.md';
const LONG = 'The northern tide pool holds ribbon snails beneath the ledge after the morning survey and this long observation stays on one line until edited.';
const CONTENT = `---\ntitle: Lantern observations\ndue: 2026-12-04\nmeeting: 2026-12-04T14:30\nsummary: ${LONG}\n---\n# Lantern observations\n\nThe tide pool is quiet.\n\nThe  boundaryhit is here.\nالموج  boundaryhit هادئ.\n\n> [!note] Survey window\n> Visit before sunrise.\n`;

async function shot(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
    }
  });
  await page.screenshot({ path: info.outputPath(artifactName(`${name}.png`)), animations: 'disabled' });
}

async function contrast(page: Page, selectors: string[]) {
  const results = await page.evaluate((selectors) => {
    const ctx = document.createElement('canvas').getContext('2d')!;
    const lum = (rgb: number[]) => rgb.slice(0, 3).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((n, v, i) => n + v * [.2126, .7152, .0722][i], 0);
    return selectors.map(selector => {
      const elements = [...document.querySelectorAll<HTMLElement>(selector)];
      const ratios = elements.map(el => {
        const ancestors: HTMLElement[] = [];
        for (let node: HTMLElement | null = el; node; node = node.parentElement) ancestors.unshift(node);
        ctx.clearRect(0, 0, 1, 1);
        for (const node of ancestors) { ctx.fillStyle = getComputedStyle(node).backgroundColor; ctx.fillRect(0, 0, 1, 1); }
        const bg = lum([...ctx.getImageData(0, 0, 1, 1).data]);
        ctx.globalAlpha = ancestors.reduce((opacity, node) => opacity * Number(getComputedStyle(node).opacity), 1);
        ctx.fillStyle = getComputedStyle(el).color; ctx.fillRect(0, 0, 1, 1); ctx.globalAlpha = 1;
        const fg = lum([...ctx.getImageData(0, 0, 1, 1).data]);
        return (Math.max(bg, fg) + .05) / (Math.min(bg, fg) + .05);
      });
      return { selector, ratio: ratios.length ? Math.min(...ratios) : 0 };
    });
  }, selectors);
  for (const result of results) expect(result.ratio, `${result.selector} contrast`).toBeGreaterThanOrEqual(result.selector === '.ws-crumb-sep' ? 3 : 4.5);
  console.log('UI contrast', results);
}

async function themedCheckbox(control: Locator) {
  expect(await control.evaluate(el => getComputedStyle(el).appearance)).toBe('none');
  await control.check();
  await expect(control).toBeChecked();
  expect(await control.evaluate(el => getComputedStyle(el, '::after').content)).toBe('""');
  await control.uncheck();
}

for (const scheme of ['light', 'dark'] as const) for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
  test(`${skin || 'default'} ${scheme}: UI review regressions`, async ({ app: page, isMobile }, info) => {
    test.skip(!!isMobile, 'This matrix exercises desktop sidebars, ribbon focus, hover and the status bar; mobile uses sheets and has no ribbon or status bar.');
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await boot(page, scheme);
    if (skin) await pickTheme(page, skin);
    await page.evaluate(async ({ path, content }) => {
      const app = window.__tessera!;
      await app.vault.create(path, content);
      await app.vault.create('References/Survey.md', '---\nrelated: "[[Review/Record 02]]"\n---\nSee [[Review/Record 02]] beside [[Review/Record 02|the alias]].\n');
      app.settings.set('editor', 'properties', 'visible');
      app.settings.set('files', 'displayTitleSource', 'property');
    }, { path: NOTE, content: CONTENT });
    await openMainNote(page, 'live', NOTE);
    for (const name of ['Edit date', 'Edit date and time']) {
      const trigger = page.getByRole('button', { name, exact: true }).first();
      await trigger.click();
      await expect(page.getByRole('dialog', { name: 'Choose a date' })).toBeVisible();
      await shot(page, info, name.replaceAll(' ', '-'));
      await trigger.click();
      await expect(page.getByRole('dialog', { name: 'Choose a date' })).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    const index = await page.locator('.lp-properties').evaluate(el => [...el.querySelectorAll<HTMLInputElement>('.pp-name')].findIndex(i => i.value === 'summary'));
    const row = page.locator('.lp-properties .pp-row').nth(index);
    await expect(row.locator('.pp-text-field')).toHaveAttribute('data-overflow', '');
    const before = await row.boundingBox();
    await row.hover();
    await expect(page.getByRole('tooltip')).toHaveText(LONG);
    expect(await row.boundingBox()).toEqual(before);
    expect(await row.locator('input.pp-input').evaluate(el => getComputedStyle(el).maskImage)).toContain('gradient');
    await shot(page, info, 'property-tooltip');
    await page.mouse.move(1400, 850);
    await row.locator('input.pp-input').focus();
    await expect(page.getByRole('tooltip')).toHaveText(LONG);
    expect(await row.boundingBox()).toEqual(before);
    await row.locator('input.pp-input').press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);

    await page.keyboard.press('Tab');
    const ribbon = page.locator('[data-ribbon-item="view:file-explorer"]');
    await ribbon.focus();
    expect(await ribbon.evaluate(el => el.matches(':focus-visible'))).toBe(true);
    expect(await ribbon.evaluate(el => getComputedStyle(el).boxShadow)).toBe('none');
    expect(await ribbon.evaluate(el => getComputedStyle(el, '::before').boxShadow)).not.toBe('none');
    await shot(page, info, 'ribbon-focus');
    await contrast(page, ['.ws-crumb-folder', '.ws-crumb-sep', '.fx-count', '.ed-word-count']);

    await openMainNote(page, 'reading', NOTE);
    await contrast(page, ['.md-callout-title-inner']);
    await page.evaluate(() => window.__tessera!.workspace.revealPane('backlinks'));
    await expect(page.locator('.bl-hit').first()).toHaveText('Lantern observations');
    await expect(page.locator('.bl-context')).toContainText(['Lantern observations', 'Lantern observations', 'the alias']);
    await contrast(page, ['.ps-file-dir', '.ps-count']);
    await shot(page, info, 'backlink-titles');

    await page.evaluate(() => window.__tessera!.commands.execute('global-search:open'));
    const search = page.locator('.sr-input-field').first();
    await search.fill('');
    await search.focus();
    await expect(page.locator('.sr-pop-desc').first()).toBeVisible();
    for (const description of await page.locator('.sr-pop-desc').all()) {
      expect(await description.evaluate(el => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await description.evaluate(el => getComputedStyle(el).whiteSpace)).toBe('normal');
    }
    await shot(page, info, 'search-operators');
    await search.fill('tide');
    await expect(page.locator('.sr-snip-hit').first()).toBeVisible();
    await contrast(page, ['.sr-toggle', '.ps-file-dir', '.ps-count']);
    await search.fill('boundaryhit');
    await expect(page.locator('.sr-snip-pre-words')).toHaveCount(2);
    const contexts = await page.locator('.sr-snip-pre-words').evaluateAll(elements => elements.map(el => [...el.children].filter(child => !child.classList.contains('sr-snip-pre-cut')).map(child => child.textContent).reverse().join('')).sort());
    expect(contexts).toEqual(['The  ', 'الموج  ']);
    await shot(page, info, 'search-bidi-whitespace');
    await search.fill('tide');
    await expect(page.locator('.sr-snip-hit').first()).toHaveText('tide');
    await page.evaluate(() => window.__tessera!.commands.execute('global-search:replace'));
    await page.locator('[data-testid=replace-input]').fill('tidal');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('.rp-pre-text').first()).toBeVisible();
    const boundary = await page.locator('.rp-pre-text').evaluateAll(elements => {
      const el = elements.find(el => el.textContent === 'The ')!;
      const text = el.firstChild!;
      const value = text.textContent!;
      const range = document.createRange(); range.setStart(text, value.length - 1); range.setEnd(text, value.length);
      return { text: value, width: range.getBoundingClientRect().width, right: range.getBoundingClientRect().right, edge: el.parentElement!.getBoundingClientRect().right };
    });
    expect(boundary.text).toMatch(/\s$/);
    expect(boundary.width).toBeGreaterThan(1);
    expect(Math.abs(boundary.right - boundary.edge)).toBeLessThanOrEqual(2);
    await shot(page, info, 'replace-whitespace');
    await search.fill('boundaryhit');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.locator('.rp-pre-text')).toHaveCount(2);
    for (const context of await page.locator('.rp-pre-text').all()) {
      const edge = await context.evaluate(el => {
        const node = el.firstChild!;
        const range = document.createRange();
        range.setStart(node, node.textContent!.length - 2); range.setEnd(node, node.textContent!.length);
        return { text: node.textContent, width: range.getBoundingClientRect().width, right: range.getBoundingClientRect().right, edge: el.parentElement!.getBoundingClientRect().right };
      });
      expect(edge.text).toMatch(/  $/);
      expect(edge.width).toBeGreaterThan(2);
      expect(Math.abs(edge.right - edge.edge)).toBeLessThanOrEqual(2);
    }
    await shot(page, info, 'replace-bidi-whitespace');

    await page.evaluate(() => window.__tessera!.ui.openSettings('files'));
    const keep = page.getByRole('textbox', { name: 'Keep attachments', exact: true });
    await keep.scrollIntoViewIfNeeded();
    expect(await keep.evaluate(el => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)).toBeGreaterThan(.95);
    await shot(page, info, 'keep-attachments');
    await page.locator('.settings-content-body').evaluate(el => el.scrollTop = 0);
    const dots = await page.locator('.settings').evaluate(el => { const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const out: string[] = []; for (let n = w.nextNode(); n; n = w.nextNode()) if (/^[.·•]$/.test(n.textContent?.trim() ?? '')) out.push(n.textContent!); return out; });
    expect(dots).toEqual([]);
    await shot(page, info, 'files-description');
    await page.getByRole('button', { name: 'Templates', exact: true }).click();
    const vars = page.locator('.setting-heading', { hasText: /^Variables$/ });
    const defaults = page.locator('.setting-heading', { hasText: /^Default templates$/ });
    await defaults.scrollIntoViewIfNeeded();
    expect(await defaults.evaluate(el => parseFloat(getComputedStyle(el).marginTop))).toBeGreaterThan(0);
    expect(await defaults.evaluate(el => getComputedStyle(el).font)).toBe(await vars.evaluate(el => getComputedStyle(el).font));
    await shot(page, info, 'template-sections');
    await closeOverlays(page);

    await page.evaluate(() => window.__tessera!.commands.execute('attachments:find-unused'));
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
    await expect(page.locator('.att-empty h3')).toHaveText('No unused attachments');
    await expect(page.locator('.att-help')).toHaveCount(0);
    await shot(page, info, 'attachments-empty');
    await page.evaluate(() => window.__tessera!.vault.create('Media/sample.bin', new Uint8Array([1, 2])));
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.locator('.att-header')).toContainText('1 unused attachment,');
    await themedCheckbox(page.getByRole('checkbox', { name: 'Select all filtered attachments' }));
    await themedCheckbox(page.getByRole('checkbox', { name: 'Select Media/sample.bin', exact: true }));
    expect(await page.getByLabel('Filter attachment paths').evaluate(el => getComputedStyle(el).borderRadius)).toBe(await page.getByRole('button', { name: 'Refresh', exact: true }).evaluate(el => getComputedStyle(el).borderRadius));
    await shot(page, info, 'attachment-controls');
    const listTop = (await page.locator('.att-grid').boundingBox())!.y;
    await page.evaluate(() => { const app = window.__tessera!; const read = app.vault.read.bind(app.vault); app.vault.read = async path => { await new Promise(r => setTimeout(r, 20)); return read(path); }; });
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.locator('.att-progress')).toBeVisible();
    expect((await page.locator('.att-grid').boundingBox())!.y).toBe(listTop);
    await shot(page, info, 'attachment-progress');
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled();
    expect((await page.locator('.att-grid').boundingBox())!.y).toBe(listTop);
    await page.getByLabel('Filter attachment paths').fill('no-such-file');
    await expect(page.locator('.att-empty h3')).toHaveText('No matching attachments');
    await expect(page.locator('.att-help')).toHaveCount(0);
    await shot(page, info, 'attachment-filter-empty');
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await expect(page.getByLabel('Filter attachment paths')).toHaveValue('');
    await expect(page.locator('.att-row')).toHaveCount(1);

    await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
    const presets = page.locator('.gs-pane');
    await expect(presets.getByRole('button', { name: 'Preset actions' })).toBeVisible();
    await themedCheckbox(presets.getByRole('checkbox', { name: 'Include layout' }));
    await shot(page, info, 'graph-checkbox');
    await presets.getByRole('button', { name: 'Save as new', exact: true }).click();
    const savePadding = await page.locator('.dialog-body').evaluate(el => getComputedStyle(el).padding);
    await closeOverlays(page);
    await presets.getByRole('button', { name: 'Preset actions' }).click();
    const menu = page.getByRole('menu');
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(12);
    expect(box.x + box.width).toBeLessThanOrEqual(1428.5);
    expect(box.y).toBeGreaterThanOrEqual(12);
    expect(box.y + box.height).toBeLessThanOrEqual(888.5);
    await shot(page, info, 'preset-menu');
    await page.getByRole('menuitem', { name: 'Import preset...', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Import graph preset' });
    expect(await dialog.locator('.dialog-body').evaluate(el => getComputedStyle(el).padding)).toBe(savePadding);
    await expect(dialog.locator('.dialog-actions .btn')).toHaveText(['Cancel', 'Import']);
    expect(['flex-end', 'flow-end', 'end']).toContain(await dialog.locator('.dialog-actions').evaluate(el => getComputedStyle(el).justifyContent));
    await shot(page, info, 'preset-import');
    await closeOverlays(page);

    await page.evaluate(async () => {
      const app = window.__tessera!;
      await app.vault.create('Review dates.base', 'filters: file.inFolder("Review")\nviews:\n  - type: table\n    name: Dates\n    order: [file.name, due, meeting]\n    tessera:\n      columnTypes: {due: date, meeting: datetime}\n');
      await app.workspace.openFile('Review dates.base');
    });
    for (const key of ['due', 'meeting']) {
      const cell = page.locator(`.db-tr[data-path="${NOTE}"] .db-td[data-col="${key}"]`);
      await cell.dblclick();
      await expect(page.getByRole('dialog', { name: 'Choose a date' })).toBeVisible();
      await shot(page, info, `database-${key}`);
      await cell.click();
      await expect(page.getByRole('dialog', { name: 'Choose a date' })).toHaveCount(0);
      await expect(cell).toHaveAttribute('aria-selected', 'true');
    }

    await openMainNote(page, 'live', NOTE);
    await page.setViewportSize({ width: 900, height: 600 });
    await page.evaluate(() => { window.__tessera!.workspace.toggleSidebar('left', true); window.__tessera!.workspace.toggleSidebar('right', true); });
    await settle(page);
    const clipped = await page.locator('.ws-status').evaluate(el => [...el.querySelectorAll<HTMLElement>('.ws-status-item')].filter(item => item.offsetWidth && item.getBoundingClientRect().right > el.getBoundingClientRect().right + 1).map(item => item.dataset.item));
    expect(clipped).toEqual([]);
    for (const item of ['readout:saved', 'readout:latency', 'readout:links', 'readout:vault']) await expect(page.locator(`.ws-status-item[data-item="${item}"]`)).toBeHidden();
    await shot(page, info, 'status-compact');
  });
}
