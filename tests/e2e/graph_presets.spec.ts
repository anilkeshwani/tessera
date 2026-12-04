import type { Page } from '@playwright/test';
import { test, expect } from './harness';
import { boot, seed } from './panes_harness';
import { isMobile } from './qa_helpers';

const picker = (page: Page) => page.getByRole('combobox', { name: /^Graph preset:/ });
const pane = (page: Page) => page.locator('.gs-pane');
/** On phones the settings pane lives in the right drawer, opened from the graph's corner button. */
async function openPane(page: Page) {
  // After a reload the body gains its phone class only once the shell has mounted.
  await page.locator('.gr-view:not(.is-compact)').first().waitFor();
  if (!(await isMobile(page)) || (await page.locator('.mb-drawer.is-right.is-open .gs-pane').count())) return;
  await page.locator('.gr-view:not(.is-compact) .gr-corner-btn[aria-label="Graph settings"]').click();
  await expect(page.locator('.mb-drawer.is-right.is-open .gs-pane')).toBeVisible();
  await page.waitForTimeout(450);
}
async function start(page: Page) {
  await boot(page);
  await seed(page, { 'Sable.md': '# Sable\n\n[[Lumen]] #sky\n', 'Lumen.md': '# Lumen\n\n[[Sable]]\n', 'Alone.md': '# Alone\n' });
  await page.evaluate(() => window.__tessera!.workspace.openView('graph'));
  await openPane(page);
  await expect(picker(page)).toBeVisible();
  await expect(page.locator('.gr-status').first()).toContainText('nodes');
  await picker(page).selectOption('builtin:notes');
}
/** A menu entry: a popup menuitem on desktop, a bottom sheet row on phones. */
async function entry(page: Page, label: string) {
  return (await isMobile(page)) ? page.locator('.sheet-row').filter({ hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) : page.getByRole('menuitem', { name: label, exact: true }).or(page.getByRole('menuitemcheckbox', { name: label, exact: true }));
}
async function menu(page: Page, label: string) {
  await openPane(page);
  await pane(page).getByRole('button', { name: 'Preset actions' }).click();
  await (await entry(page, label)).click();
}
async function nameDialog(page: Page, title: string, name: string, action: string) {
  const dialog = page.getByRole('dialog', { name: title });
  await dialog.getByRole('textbox').fill(name);
  await dialog.getByRole('button', { name: action, exact: true }).click();
  await expect(dialog).toHaveCount(0);
}
async function selected(page: Page, name: string) {
  await openPane(page);
  await expect(picker(page)).toHaveAttribute('aria-label', `Graph preset: ${name}`);
}
const stored = (page: Page) => page.evaluate(async () => JSON.parse(await window.__tessera!.fs.readText('.tessera/graph-presets.json')));

test('recovers a failed preset read before saving a default', async ({ app: page }) => {
  await boot(page);
  await seed(page, { 'Sable.md': '# Sable\n\n[[Lumen]]\n', 'Lumen.md': '# Lumen\n\n[[Sable]]\n' });
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.fs.writeText('.tessera/graph-presets.json', JSON.stringify({ version: 1, presets: [{ id: 'preset:sky', name: 'Saved sky', scope: 'global', options: {}, includeLayout: false }], defaults: {} }));
    const read = app.fs.readText.bind(app.fs);
    app.fs.readText = async (path) => {
      if (path === '.tessera/graph-presets.json') {
        app.fs.readText = read;
        throw new Error('Synthetic read failure');
      }
      return read(path);
    };
    app.workspace.openView('graph');
  });
  await openPane(page);
  await expect(pane(page).getByText('Could not load presets.', { exact: true })).toBeVisible();
  await expect(page.locator('.gr-status').first()).toContainText('nodes');
  expect((await stored(page)).presets.map((p: any) => p.id)).toEqual(['preset:sky']);
  await pane(page).getByRole('button', { name: 'Retry loading presets' }).click();
  await picker(page).selectOption('builtin:notes');
  await menu(page, 'Set as default for new global graph tabs');
  await expect.poll(async () => (await stored(page)).defaults.global).toBe('builtin:notes');
  expect((await stored(page)).presets.map((p: any) => p.id)).toEqual(['preset:sky']);
  await picker(page).selectOption('preset:sky');
  await selected(page, 'Saved sky');
});

for (const ctrlKey of [true, false]) test(`persists immediate wheel zoom with ctrl=${ctrlKey}`, async ({ app: page }) => {
  await start(page);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.getStats().settled)).toBe(true);
  await pane(page).getByRole('checkbox', { name: 'Include layout' }).check();
  await pane(page).getByRole('button', { name: 'Save as new', exact: true }).click();
  await nameDialog(page, 'Save graph preset', 'Trackpad sky', 'Save');
  await expect(picker(page)).toHaveValue(/^preset:/);
  await picker(page).selectOption(await picker(page).inputValue());
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.getStats().settled)).toBe(true);
  await selected(page, 'Trackpad sky');
  const camera = await page.evaluate((ctrlKey) => {
    const host = document.querySelector('.gr-view:not(.is-compact)') as any;
    const canvas = host.querySelector('.gr-labels');
    const rect = canvas.getBoundingClientRect();
    canvas.dispatchEvent(new WheelEvent('wheel', { ctrlKey, deltaY: -5, clientX: rect.x + rect.width / 3, clientY: rect.y + rect.height / 3, cancelable: true }));
    return host.__graph.captureLayout().camera;
  }, ctrlKey);
  await selected(page, 'Trackpad sky (modified)');
  await expect.poll(() => page.evaluate(() => (window.__tessera!.workspace.activeLeaf()!.viewState().state!.graphPreset as any).layout.camera)).toEqual(camera);
  await page.evaluate(async () => {
    await window.__tessera!.settings.flush();
    await (window.__tessera!.workspace as any).flush();
  });
  await page.reload();
  await selected(page, 'Trackpad sky (modified)');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any)?.__graph.captureLayout().camera)).toEqual(camera);
});

test('keeps pins removed during restoration out of the reopened tab', async ({ app: page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await start(page);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.getStats().settled)).toBe(true);
  await page.locator('.gr-stage').first().evaluate((el) => (el as HTMLElement).style.setProperty('--duration', '5s'));
  await menu(page, 'Import preset...');
  const dialog = page.getByRole('dialog', { name: 'Import graph preset' });
  await dialog.getByRole('textbox').fill(JSON.stringify({ version: 1, name: 'Moving sky', scope: 'global', options: {}, includeLayout: true, layout: { camera: { x: 0, y: 0, zoom: 1 }, pins: [{ id: 'Sable.md', x: 1000, y: 1000 }] } }));
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => page.evaluate(() => {
    const g = (document.querySelector('.gr-view:not(.is-compact)') as any).__graph;
    return !!g.layoutTarget && g.pinnedCount === 1;
  })).toBe(true);
  await pane(page).getByRole('button', { name: 'Unpin all', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.captureLayout().pins)).toEqual([]);
  await selected(page, 'Moving sky (modified)');
  await page.evaluate(async () => {
    await window.__tessera!.settings.flush();
    await (window.__tessera!.workspace as any).flush();
  });
  await page.reload();
  await selected(page, 'Moving sky (modified)');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any)?.__graph.captureLayout().pins)).toEqual([]);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.getStats().settled)).toBe(true);
  expect(await page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.pinnedCount)).toBe(0);
});

test('limits group editing to 64 without breaking the settings pane', async ({ app: page }) => {
  test.setTimeout(60_000);
  await start(page);
  await pane(page).locator('.ps-section-toggle', { hasText: 'Groups' }).click();
  const add = pane(page).getByRole('button', { name: 'New group', exact: true });
  for (let i = 0; i < 64; i++) await add.click();
  await expect(pane(page).getByRole('textbox', { name: 'Group query', exact: true })).toHaveCount(64);
  await expect(add).toBeDisabled();
  await expect(pane(page).getByText('Up to 64 groups per graph.', { exact: true })).toBeVisible();
  await selected(page, 'Notes only (modified)');
  await pane(page).getByRole('button', { name: 'Remove group', exact: true }).last().click();
  await expect(add).toBeEnabled();
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(add).toBeDisabled();
  await pane(page).getByRole('button', { name: 'Save as new', exact: true }).click();
  await nameDialog(page, 'Save graph preset', 'Many groups', 'Save');
  await selected(page, 'Many groups');
  expect((await stored(page)).presets[0].options.groups).toHaveLength(64);
});

test('saves, switches, updates, renames, duplicates, exports, imports and restores presets', async ({ app: page }) => {
  test.setTimeout(120_000);
  await start(page);
  await pane(page).getByRole('switch', { name: 'Tags', exact: true }).click();
  await selected(page, 'Notes only (modified)');
  await pane(page).getByRole('button', { name: 'Save as new', exact: true }).click();
  await nameDialog(page, 'Save graph preset', 'Sky notes', 'Save');
  await selected(page, 'Sky notes');
  const id = await picker(page).inputValue();
  await picker(page).selectOption('builtin:everything');
  await expect(pane(page).getByRole('switch', { name: 'Attachments', exact: true })).toHaveAttribute('aria-checked', 'true');
  await picker(page).selectOption(id);
  await expect(pane(page).getByRole('switch', { name: 'Attachments', exact: true })).toHaveAttribute('aria-checked', 'false');
  await pane(page).getByRole('switch', { name: 'Tags', exact: true }).click();
  await selected(page, 'Sky notes (modified)');
  await pane(page).getByRole('button', { name: 'Update', exact: true }).click();
  await selected(page, 'Sky notes');
  await menu(page, 'Rename');
  await nameDialog(page, 'Rename graph preset', 'Star maps', 'Rename');
  await selected(page, 'Star maps');
  await menu(page, 'Duplicate');
  await nameDialog(page, 'Duplicate graph preset', 'Star maps copy', 'Duplicate');
  await selected(page, 'Star maps copy');
  await menu(page, 'Delete');
  await page.getByRole('dialog', { name: 'Delete graph preset' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await selected(page, 'Unsaved settings');
  await picker(page).selectOption(id);

  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { (window as any).__presetClipboard = text; } } }));
  await menu(page, 'Export preset...');
  const json = await page.getByRole('dialog', { name: 'Export graph preset' }).getByRole('textbox', { name: 'Preset JSON' }).inputValue();
  await page.getByRole('button', { name: 'Copy to clipboard' }).click();
  expect(await page.evaluate(() => (window as any).__presetClipboard)).toBe(json);
  await menu(page, 'Import preset...');
  const imported = JSON.parse(json);
  imported.name = 'Imported stars';
  await page.getByRole('dialog', { name: 'Import graph preset' }).getByRole('textbox', { name: 'Preset JSON' }).fill(JSON.stringify(imported));
  await page.getByRole('dialog', { name: 'Import graph preset' }).getByRole('button', { name: 'Import', exact: true }).click();
  await selected(page, 'Imported stars');
  const importedId = await picker(page).inputValue();
  await menu(page, 'Set as default for new global graph tabs');
  await expect.poll(async () => (await stored(page)).defaults.global).toBe(importedId);
  await page.evaluate(() => window.__tessera!.workspace.openView('graph', { target: 'tab' }));
  await openPane(page);
  await selected(page, 'Imported stars');
  await expect(picker(page)).toHaveValue(importedId);
  await page.evaluate(() => window.__tessera!.workspace.openView('localgraph', { target: 'tab', state: { center: 'Sable.md' } }));
  await openPane(page);
  await expect(pane(page).locator('.gs-target')).toContainText('Local graph');
  await picker(page).selectOption('builtin:tags');
  await menu(page, 'Set as default for new local graph tabs');
  await expect.poll(async () => (await stored(page)).defaults.local).toBe('builtin:tags');
  await page.evaluate(() => window.__tessera!.workspace.openView('localgraph', { target: 'tab', state: { center: 'Lumen.md' } }));
  await openPane(page);
  await selected(page, 'Tags and notes');
  await page.evaluate(() => window.__tessera!.workspace.openView('graph', { target: 'tab' }));
  await openPane(page);
  await selected(page, 'Imported stars');
  await pane(page).getByPlaceholder('Search files').fill('Sable');
  await selected(page, 'Imported stars (modified)');
  const before = await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.settings.flush();
    await (app.workspace as any).flush();
    return app.workspace.activeLeaf()!.viewState().state!.graphPreset;
  });
  await page.reload();
  await page.waitForSelector('.ws-root');
  await openPane(page);
  await expect(picker(page)).toHaveValue(importedId);
  await selected(page, 'Imported stars (modified)');
  await expect(pane(page).getByPlaceholder('Search files')).toHaveValue('Sable');
  expect(await page.evaluate(() => {
    const p = window.__tessera!.workspace.activeLeaf()!.viewState().state!.graphPreset as any;
    return { id: p.id, options: p.options, includeLayout: p.includeLayout };
  })).toEqual({ id: (before as any).id, options: (before as any).options, includeLayout: (before as any).includeLayout });
  await menu(page, 'Reset to defaults');
  await selected(page, 'Notes only');
  await expect(pane(page).getByPlaceholder('Search files')).toHaveValue('');
  await page.evaluate(() => {
    const input = document.querySelector('.gs-pane input[placeholder="Search files"]') as HTMLInputElement;
    input.value = 'discard this draft';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const reset = [...document.querySelectorAll<HTMLButtonElement>('.gs-pane button')].find((b) => b.textContent === 'Restore defaults');
    reset!.click();
  });
  await page.waitForTimeout(350);
  await expect(pane(page).getByPlaceholder('Search files')).toHaveValue('');
  await page.evaluate(() => window.__tessera!.commands.execute('graph:preset-next'));
  await selected(page, 'Tags and notes');
  await page.evaluate(() => window.__tessera!.commands.execute('graph:preset-previous'));
  await selected(page, 'Notes only');
  await page.evaluate(() => window.__tessera!.commands.execute('graph:preset-apply'));
  await expect(page.getByPlaceholder('Apply graph preset')).toBeVisible();
  await page.keyboard.press('Escape');
  // The corner button sits under the phone drawer, so close the drawer first.
  if (await isMobile(page)) await page.locator('.mb-backdrop').click({ position: { x: 30, y: 600 } });
  await page.getByRole('button', { name: 'Graph presets', exact: true }).last().click();
  await expect(await entry(page, 'Apply preset...')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('validates pasted JSON and keeps built-in presets read-only', async ({ app: page }) => {
  await start(page);
  await pane(page).getByRole('button', { name: 'Preset actions' }).click();
  for (const name of ['Update', 'Rename', 'Delete']) {
    const item = await entry(page, name);
    if (await isMobile(page)) await expect(item).toBeDisabled();
    else await expect(item).toHaveAttribute('aria-disabled', 'true');
  }
  await page.keyboard.press('Escape');
  await menu(page, 'Import preset...');
  const dialog = page.getByRole('dialog', { name: 'Import graph preset' });
  await dialog.getByRole('textbox').fill('{"version":1,"name":"Unsafe","scope":"global","options":{"groups":[{"query":"<script>alert(1)</script>","color":"url(https://invalid)"}]}}');
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('hex digits');
  await expect(picker(page)).toHaveValue('builtin:notes');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
});

test('refreshes cached preset models when the vault changes', async ({ app: page }) => {
  await start(page);
  await picker(page).selectOption('builtin:everything');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model.index.has('Alone.md'))).toBe(true);
  await page.evaluate(() => { (window as any).__presetModel = (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model; });
  await picker(page).selectOption('builtin:notes');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model.index.has('Alone.md'))).toBe(false);
  await picker(page).selectOption('builtin:everything');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model === (window as any).__presetModel)).toBe(true);
  await picker(page).selectOption('builtin:notes');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model.index.has('Alone.md'))).toBe(false);
  await page.evaluate(async () => {
    await window.__tessera!.vault.create('Harbor.md', '# Harbor\n\n[[Sable]]\n');
  });
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model.index.has('Harbor.md'))).toBe(true);
  await picker(page).selectOption('builtin:everything');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model.index.has('Alone.md'))).toBe(true);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model.index.has('Harbor.md'))).toBe(true);
  await picker(page).selectOption('builtin:notes');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model.index.has('Alone.md'))).toBe(false);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.model.index.has('Harbor.md'))).toBe(true);
});

test('keeps an idle local graph stable while persisting its layout', async ({ app: page }) => {
  await start(page);
  await page.evaluate(() => window.__tessera!.workspace.openView('localgraph', { target: 'tab', state: { center: 'Sable.md' } }));
  await expect(pane(page).locator('.gs-target')).toContainText('Local graph');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view.is-local:not(.is-compact)') as any)?.__graph.getStats().settled)).toBe(true);
  await page.waitForTimeout(500);
  const version = await page.evaluate(() => (document.querySelector('.gr-view.is-local:not(.is-compact)') as any).__graph.version);
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => (document.querySelector('.gr-view.is-local:not(.is-compact)') as any).__graph.version)).toBe(version);
});

for (const reducedMotion of ['reduce', 'no-preference'] as const) test(`restores camera and pinned targets with motion=${reducedMotion}`, async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'drives mouse drag and wheel on the canvas; the phone canvas is behind the settings drawer and uses touch gestures');
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion });
  await start(page);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.getStats().frames)).toBeGreaterThan(0);
  const node = await page.evaluate(() => {
    const host = document.querySelector('.gr-view:not(.is-compact)') as any;
    const g = host.__graph;
    const p = g.screenPosition('Sable.md');
    const r = host.getBoundingClientRect();
    return { x: p.x + r.left, y: p.y + r.top };
  });
  await page.mouse.move(node.x, node.y);
  await page.mouse.down();
  await page.mouse.move(node.x + 40, node.y + 25, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.pinnedCount)).toBeGreaterThan(0);
  await page.mouse.wheel(0, -150);
  await page.waitForTimeout(500);
  await pane(page).getByRole('checkbox', { name: 'Include layout' }).check();
  await page.evaluate(() => window.__tessera!.commands.execute('graph:preset-save'));
  await nameDialog(page, 'Save graph preset', 'Pinned sky', 'Save');
  await selected(page, 'Pinned sky');
  const id = await picker(page).inputValue();
  const saved = (await stored(page)).presets.find((p: any) => p.id === id).layout;
  await pane(page).getByRole('button', { name: 'Unpin all', exact: true }).click();
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.pinnedCount)).toBe(0);
  await picker(page).selectOption('builtin:notes');
  await page.locator('.gr-view:not(.is-compact)').hover();
  await page.mouse.wheel(0, 180);
  await page.waitForTimeout(350);
  await picker(page).selectOption(id);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.captureLayout())).toEqual(saved);
  await page.waitForTimeout(350);
  await selected(page, 'Pinned sky');
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.settings.flush();
    await (app.workspace as any).flush();
  });
  await page.reload();
  await selected(page, 'Pinned sky');
  await expect.poll(() => page.evaluate(() => (document.querySelector('.gr-view:not(.is-compact)') as any).__graph.captureLayout())).toEqual(saved);
});

test('presets fit the default theme and every skin in light and dark', async ({ app: page }, info) => {
  test.setTimeout(90_000);
  await start(page);
  for (const themeName of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic']) {
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(({ themeName, theme }) => {
        window.__tessera!.settings.set('appearance', 'themeName', themeName);
        window.__tessera!.settings.set('appearance', 'theme', theme);
      }, { themeName, theme });
      await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${theme}`));
      await page.waitForTimeout(250);
      await expect(picker(page)).toBeVisible();
      const clipped = await pane(page).locator('[data-section="presets"] .gs-body').evaluate((el) => el.scrollWidth > el.clientWidth);
      expect(clipped).toBe(false);
      const contrast = await pane(page).locator('.gs-preset-status').first().evaluate((el) => {
        const ctx = document.createElement('canvas').getContext('2d')!;
        const rgb = (color: string) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1); return [...ctx.getImageData(0, 0, 1, 1).data]; };
        const layers: number[][] = [];
        for (let e: Element | null = el; e; e = e.parentElement) layers.push(rgb(getComputedStyle(e).backgroundColor));
        const bg = layers.reverse().reduce((under, c) => c.slice(0, 3).map((v, i) => v * c[3] / 255 + under[i] * (1 - c[3] / 255)), [255, 255, 255]);
        const lum = (c: number[]) => c.slice(0, 3).map((v) => v / 255).map((v) => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
        const a = lum(rgb(getComputedStyle(el).color)), b = lum(bg);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      });
      expect(contrast).toBeGreaterThanOrEqual(4.5);
      await picker(page).focus();
      await expect(picker(page)).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(pane(page).getByRole('button', { name: 'Preset actions' })).toBeFocused();
      await page.keyboard.press('Tab');
      const layout = pane(page).getByRole('checkbox', { name: 'Include layout' });
      await expect(layout).toBeFocused();
      expect(await layout.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
      await page.screenshot({ path: info.outputPath(`graph-presets-${themeName.replace(':', '-') || 'default'}-${theme}.png`) });
    }
  }
});
