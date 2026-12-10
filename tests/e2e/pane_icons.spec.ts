import type { Locator, Page } from '@playwright/test';
import { FileSliders, Info, TableOfContents, type IconNode } from 'lucide';
import { iconMarkup } from '../../src/ui/icons';
import type { WorkspaceImpl } from '../../src/ui/workspace/workspace';
import { boot, expect, NOTES, seed, test } from './panes_harness';
import { pickTheme } from './skin_acceptance_support';
import { artifactName } from './artifact_name';

const PANES = [
  ['file-explorer', 'files', 'file-explorer:open', 'Show file explorer'],
  ['localgraph', 'local-graph', 'graph:open-local', 'Graph view: Open local graph'],
  ['outline', 'document-outline', 'outline:open', 'Outline: show outline'],
  ['file-properties', 'file-properties', 'properties:open', 'Properties view: show file properties'],
  ['all-properties', 'properties', 'properties:open-vault', 'Properties view: show all properties'],
] as const;

async function start(page: Page) {
  await boot(page);
  await seed(page, NOTES);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.workspace.openFile('Atlas.md');
    const ws = app.workspace as WorkspaceImpl;
    ws.setSidebarWidth('right', 640);
    ws.setSidebarWidth('left', 400);
    ws.revealPane('outline');
  });
  await expect(page.locator('.ou-row')).toHaveCount(3);
}

async function expectIcon(control: Locator, name: string) {
  const svg = control.locator('svg').first();
  await expect(svg).toHaveAttribute('aria-hidden', 'true');
  await expect(svg).toHaveAttribute('viewBox', '0 0 24 24');
  await expect(svg).toHaveAttribute('stroke', 'currentColor');
  expect(await svg.evaluate((el, markup) => {
    const expected = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    expected.innerHTML = markup;
    return el.innerHTML === expected.innerHTML;
  }, iconMarkup(name)), name).toBe(true);
}

test('pane icons follow commands, menus, tabs and mobile drawers', async ({ app: page }) => {
  test.setTimeout(90_000);
  // Ribbon and sidebars first, then the phone drawers after narrowing the viewport below.
  await page.setViewportSize({ width: 1280, height: 800 });
  await start(page);
  const files = page.locator('[data-ribbon-item="view:file-explorer"]');
  await expectIcon(files, 'files');
  await files.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowUp');
  await expect(files).toBeFocused();

  for (const [pane, icon, command, label] of PANES) {
    await page.evaluate(() => window.__tessera!.commands.execute('command-palette:open'));
    await page.locator('.suggest-input').fill(label);
    const choice = page.locator('.suggest-item').filter({ hasText: label }).first();
    await expectIcon(choice, icon);
    await page.keyboard.press('Escape');
    await page.evaluate((id) => window.__tessera!.commands.execute(id), command);
    if (pane === 'localgraph') {
      await expectIcon(page.locator('.ws-tab').filter({ hasText: 'Local graph of Atlas' }), icon);
      await page.evaluate(() => {
        for (const leaf of window.__tessera!.workspace.leaves()) if (leaf.viewState().type === 'localgraph') leaf.close();
      });
    }
    await page.evaluate((id) => window.__tessera!.workspace.revealPane(id), pane);
    const tab = page.locator(`.ws-sidebar [data-pane="${pane}"]`);
    await expectIcon(tab, icon);
    if (pane !== 'file-explorer') {
      await tab.focus();
      await page.keyboard.press('Enter');
      await expect(tab).toHaveAttribute('aria-selected', 'true');
    }
  }

  await page.locator('.ws-leaf .ws-view-header').getByRole('button', { name: 'More options' }).click();
  await expectIcon(page.getByRole('menuitem', { name: 'Reveal in file explorer', exact: true }), 'files');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const ws = window.__tessera!.workspace as WorkspaceImpl;
    ws.setSidebarWidth('right', 220);
    ws.revealPane('backlinks');
  });
  await page.locator('.ws-sidebar.is-right .ws-pane-more').click();
  await expectIcon(page.getByRole('menuitem', { name: 'File properties', exact: true }), 'file-properties');
  await expectIcon(page.getByRole('menuitem', { name: 'All properties', exact: true }), 'properties');
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: 'Open left sidebar', exact: true })).toBeVisible();
  for (const [pane, icon] of PANES) {
    await page.evaluate((id) => window.__tessera!.workspace.revealPane(id), pane);
    const tab = page.locator(`.mb-drawer.is-open [data-pane="${pane}"]`);
    await expectIcon(tab, icon);
    await expect(tab).toHaveAttribute('aria-selected', 'true');
  }
});

const markup = (node: IconNode) => node.map(([tag, attrs]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`).join('');
const CANDIDATES = [
  { name: 'Stepped headings / file details', outline: iconMarkup('document-outline'), properties: iconMarkup('file-properties') },
  { name: 'Table of contents / file sliders', outline: markup(TableOfContents), properties: markup(FileSliders) },
  { name: 'Table of contents / info', outline: markup(TableOfContents), properties: markup(Info) },
];

test('compares sidebar candidates at 16, 18 and 24 px in every skin and scheme', async ({ app: page, context }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1920, height: 850 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await start(page);
  await page.evaluate(() => {
    const ws = window.__tessera!.workspace as WorkspaceImpl;
    ws.setSidebarWidth('left', 640);
    // The web build omits Git; include its registration to compare the desktop ribbon.
    ws.registerPane({ id: 'git', title: 'Source control', icon: 'git-branch', side: 'left', order: 40, component: () => null as never });
  });
  const gallery = await context.newPage();
  await gallery.setViewportSize({ width: 1280, height: 1100 });
  try {
    for (const skin of ['', 'editorial', 'instrument', 'mosaic'] as const) {
      await pickTheme(page, skin ? `builtin:${skin}` : '');
      for (const scheme of ['light', 'dark'] as const) {
        await page.evaluate((theme) => window.__tessera!.settings.set('appearance', 'theme', theme), scheme);
        await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
        await page.evaluate(() => document.fonts.ready);
        const captures: { label: string; image: string }[] = [];
        await page.locator('.ws-ribbon svg').evaluateAll((els) => {
          for (const el of els) { el.setAttribute('width', '16'); el.setAttribute('height', '16'); }
        });
        const ribbon = await page.locator('.ws-ribbon').boundingBox();
        await page.screenshot({ path: info.outputPath(artifactName(`${skin || 'default'}-${scheme}-ribbon-16.png`)), clip: ribbon!, animations: 'disabled' });
        for (const candidate of CANDIDATES) {
          for (const size of [16, 18, 24]) {
            await page.evaluate(({ candidate, size }) => {
              for (const [id, html] of [['outline', candidate.outline], ['file-properties', candidate.properties]]) {
                document.querySelector(`.ws-sidebar.is-right [data-pane="${id}"] svg`)!.innerHTML = html;
              }
              for (const svg of document.querySelectorAll('.ws-pane-tabs svg, .ws-ribbon svg')) {
                svg.setAttribute('width', String(size));
                svg.setAttribute('height', String(size));
              }
            }, { candidate, size });
            const clip = await page.locator('.ws-sidebar.is-right .ws-sidebar-head').boundingBox();
            expect(clip).not.toBeNull();
            const image = await page.screenshot({ clip: clip!, animations: 'disabled' });
            captures.push({ label: `${candidate.name}, ${size} px`, image: image.toString('base64') });
          }
        }
        await page.evaluate(() => window.__tessera!.settings.set('appearance', 'showRibbon', false));
        for (const size of [16, 18, 24]) {
          await page.locator('.ws-sidebar.is-left [data-pane="file-explorer"]').waitFor({ state: 'visible' });
          await page.locator('.ws-sidebar.is-left .ws-pane-tabs svg').evaluateAll((els, s) => {
            for (const el of els) { el.setAttribute('width', String(s)); el.setAttribute('height', String(s)); }
          }, size);
          const clip = await page.locator('.ws-sidebar.is-left .ws-sidebar-head').boundingBox();
          const image = await page.screenshot({ clip: clip!, animations: 'disabled' });
          captures.push({ label: `Explorer and neighboring tabs, ${size} px`, image: image.toString('base64') });
        }
        await page.evaluate(() => window.__tessera!.settings.set('appearance', 'showRibbon', true));
        await page.evaluate((selected) => {
          document.querySelector('.ws-sidebar.is-right [data-pane="outline"] svg')!.innerHTML = selected.outline;
          document.querySelector('.ws-sidebar.is-right [data-pane="file-properties"] svg')!.innerHTML = selected.properties;
          for (const svg of document.querySelectorAll('.ws-pane-tabs svg')) { svg.setAttribute('width', '16'); svg.setAttribute('height', '16'); }
          for (const svg of document.querySelectorAll('.ws-ribbon svg')) { svg.setAttribute('width', '20'); svg.setAttribute('height', '20'); }
        }, CANDIDATES[0]);
        await page.screenshot({ path: info.outputPath(artifactName(`${skin || 'default'}-${scheme}-workspace.png`)), animations: 'disabled' });
        await gallery.setContent(`<h1>${skin || 'Default'} ${scheme}</h1><main style="display:grid;grid-template-columns:1fr 1fr;gap:8px">${captures.map((c) => `<section><p>${c.label}</p><img src="data:image/png;base64,${c.image}" style="max-width:100%"></section>`).join('')}</main>`);
        await gallery.screenshot({ path: info.outputPath(artifactName(`${skin || 'default'}-${scheme}-candidates.png`)), fullPage: true });
      }
    }
  } finally {
    await gallery.close();
  }
});
