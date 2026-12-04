import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

const SHOTS = process.env.TESSERA_SKIN_SHOTS;
const THEMES = ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const;
const FOLDERS = ['Fieldwork', 'Habitats', 'Organisms', 'Measurements', 'Methods', 'Questions'];
const SUBJECTS = ['Glass basin', 'Copper shelf', 'Moon inlet', 'Ribbon channel', 'Quiet ledge', 'Foam hollow', 'Pearl ridge', 'Drift pocket', 'Salt arch', 'Evening transect'];
const LONG_NOTE = 'Fieldwork/Glass basin field journal.md';

test.skip(!SHOTS, 'Set TESSERA_SKIN_SHOTS to the screenshot output directory');
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

function notebook(): Record<string, string> {
  const files: Record<string, string> = {};
  const path = (folder: number, note: number) => folder === 0 && note === 0
    ? LONG_NOTE : `${FOLDERS[folder]}/${SUBJECTS[note]} ${FOLDERS[folder].toLowerCase()}.md`;
  for (let f = 0; f < FOLDERS.length; f++) {
    for (let n = 0; n < SUBJECTS.length; n++) {
      const title = path(f, n).split('/').pop()!.slice(0, -3);
      const links = [path(f, (n + 1) % 10), path((f + 1) % 6, n), LONG_NOTE]
        .filter((p) => p !== path(f, n)).map((p) => `[[${p.slice(0, -3)}]]`).join(' and ');
      files[path(f, n)] = `---
tags: [tide-pool, ${FOLDERS[f].toLowerCase()}]
status: observing
site: ${SUBJECTS[n]}
salinity: ${29 + n % 5}
survey: 2042-06-${String(n + 10).padStart(2, '0')}
---
# ${title}

The tide pool at ${SUBJECTS[n]} holds a shallow ribbon of clear water. This invented notebook follows the changing pools of Lantern Shoal. #field-notes #water/salinity

## Connections

Compare ${links}. Each tide pool observation uses the same depth marker and sampling interval.

## Observation

Fine sand collects below the ledge while ribbon snails gather near the shade. The tide pool salinity rises as the water warms.[^sample]

> [!note] Sampling window
> Read the tide pool marker before disturbing the surface.

| Interval | Depth (cm) | Salinity |
| --- | --- | --- |
| Early | ${12 + n} | 31 |
| Late | ${9 + n} | 33 |

- [x] Mark the tide pool boundary
- [ ] Repeat the salinity reading
- [ ] Compare the shaded ledge

\`\`\`ts
const depths = [12, 10, 9];
const mean = depths.reduce((sum, depth) => sum + depth, 0) / depths.length;
\`\`\`

[^sample]: All measurements and organisms in this notebook are fictional.
`;
    }
  }
  files[LONG_NOTE] += Array.from({ length: 32 }, (_, i) => `
## Survey interval ${i + 1}

The tide pool changes slowly beneath the glassy surface. A narrow band of foam marks the previous waterline. Small ribbon snails cluster around the sheltered stone while pale fronds bend toward the channel. The salinity reading belongs beside the depth record so the next survey can compare the same patch of water.

See [[${path(3, i % 10).slice(0, -3)}]] for the measurement log and [[${path(5, i % 10).slice(0, -3)}]] for an open question.
`).join('');
  return files;
}

async function boot(page: Page): Promise<void> {
  // A separate browser vault keeps demo notes out of the graph and search screenshots.
  await page.route(`${ORIGIN}/__skin_seed`, (route) => route.fulfill({
    body: '<!doctype html><title>Skin tour seed</title>', contentType: 'text/html',
  }));
  await page.goto(`${ORIGIN}/__skin_seed`);
  await page.evaluate(async (files) => {
    const id = 'skin-tour-lantern-shoal';
    const top = await navigator.storage.getDirectory();
    const vaults = await top.getDirectoryHandle('vaults', { create: true });
    const root = await vaults.getDirectoryHandle(id, { create: true });
    for (const [path, text] of Object.entries(files)) {
      const [folder, name] = path.split('/');
      const dir = await root.getDirectoryHandle(folder, { create: true });
      const file = await dir.getFileHandle(name, { create: true });
      const writer = await file.createWritable();
      await writer.write(text);
      await writer.close();
    }
    localStorage.setItem('tessera:vaults', JSON.stringify({
      vaults: [{ id, name: 'Lantern Shoal notebook', lastOpened: 0 }], lastOpenedId: id,
    }));
  }, notebook());
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const signature = () => JSON.stringify([
      ...Array.from(document.documentElement.attributes)
        .filter((a) => a.name.startsWith('data-layout-') || a.name === 'class')
        .map((a) => [a.name, a.value]).sort(),
      document.getElementById('tessera-theme')?.textContent,
    ]);
    let previous = signature();
    let quietSince = performance.now();
    const deadline = quietSince + 10_000;
    while (performance.now() < deadline) {
      await document.fonts.ready;
      await new Promise((resolve) => setTimeout(resolve, 100));
      const next = signature();
      if (next !== previous || document.fonts.status !== 'loaded') quietSince = performance.now();
      previous = next;
      if (performance.now() - quietSince >= 600) return;
    }
    throw new Error('Fonts or skin layout did not settle');
  });
}

async function command(page: Page, id: string): Promise<void> {
  expect(await page.evaluate((key) => window.__tessera!.commands.execute(key), id), `Command ${id} is available`).toBe(true);
}

const OVERLAYS = '.modal-settings, .modal-container, .suggest-input';

/** Closes dialogs and the palette; a click on the page first gives Escape a focused target. */
async function closeOverlays(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    if (await page.locator(OVERLAYS).count() === 0) return;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    if (attempt === 2) await page.mouse.click(720, 880).catch(() => undefined);
  }
  await expect(page.locator(OVERLAYS)).toHaveCount(0);
}

let leftWidth = 0;

async function mainScreen(page: Page): Promise<void> {
  await closeOverlays(page);
  await page.evaluate((width) => {
    const ws = window.__tessera!.workspace as unknown as { setSidebarWidth?: (side: 'left', width: number) => void };
    if (width && ws.setSidebarWidth) ws.setSidebarWidth('left', width);
  }, leftWidth);
  await page.evaluate(async (path) => {
    const app = window.__tessera!;
    await app.workspace.openFile(path, { state: { mode: 'live', scroll: 0, cursor: 0 } });
    app.workspace.revealPane('file-explorer');
    app.workspace.toggleSidebar('right', false);
  }, LONG_NOTE);
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('.fx-tree')).toBeVisible();
  await page.locator('.cm-scroller').evaluate((el) => el.scrollTo(0, 0));
}

for (const theme of THEMES) {
  for (const scheme of ['light', 'dark'] as const) {
    const label = theme.replace('builtin:', '') || 'default';
    test(`${label} ${scheme}: skin visual tour`, async ({ app: page }, info) => {
      test.skip(info.project.name !== 'desktop', 'Desktop project only');
      test.setTimeout(240_000);
      page.setDefaultTimeout(15_000);
      mkdirSync(SHOTS!, { recursive: true });
      const written: string[] = [];
      const failed: string[] = [];
      const skipped: string[] = [];
      try {
        await boot(page);
        leftWidth = await page.evaluate(() => (window.__tessera!.workspace as unknown as { sidebars?: { left?: { width?: number } } }).sidebars?.left?.width ?? 0);
        await page.evaluate(() => window.__tessera!.ui.openSettings('themes'));
        await expect(page.locator('[data-theme-key="builtin:paper"]')).toBeAttached();
        const available = await page.locator('[data-theme-key]').evaluateAll((els) => els.map((el) => el.getAttribute('data-theme-key')));
        if (!available.includes(theme)) skipped.push(`Theme ${theme || 'default'} is absent from the theme list`);
        test.skip(!available.includes(theme), `Theme ${theme || 'default'} is absent from the theme list`);
        await page.keyboard.press('Escape');
        await page.mouse.move(1435, 895);
        await page.emulateMedia({ colorScheme: scheme });
        await page.evaluate(({ theme, scheme }) => {
          const settings = window.__tessera!.settings;
          settings.set('appearance', 'themeName', theme);
          settings.set('appearance', 'theme', scheme);
        }, { theme, scheme });
        await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
        await page.waitForFunction((key) => {
          const css = document.getElementById('tessera-theme')?.textContent ?? '';
          return key ? css.length > 100 : css.length === 0;
        }, theme);
        await settle(page);

        const shot = async (screen: string, prepare: () => Promise<boolean | void>) => {
          try {
            await test.step(screen, async () => {
              if (await prepare() === false) {
                skipped.push(`${screen}: unavailable in this browser build`);
                return;
              }
              await settle(page);
              const filename = `${label}-${scheme}-${screen}.png`;
              await page.screenshot({ path: join(SHOTS!, filename), fullPage: false });
              written.push(filename);
            });
          } catch (error) {
            failed.push(`${screen}: ${error instanceof Error ? error.message : String(error)}`);
          }
        };

        await shot('main', () => mainScreen(page));
        await shot('reading', async () => {
          await mainScreen(page);
          await command(page, 'editor:toggle-reading');
          await expect(page.locator('.md-reading .md-section:not(.is-empty)').first()).toBeVisible();
        });
        await shot('palette', async () => {
          await mainScreen(page);
          const query = await page.evaluate(() => window.__tessera!.commands.available()
            .some((c) => c.id.startsWith('git:') || /\bgit\b/i.test(c.name)) ? 'git' : 'open');
          await command(page, 'command-palette:open');
          await page.locator('.suggest-input').fill(query);
          await expect(page.locator('.suggest-item').first()).toBeVisible();
        });
        await shot('search', async () => {
          await mainScreen(page);
          await command(page, 'global-search:open');
          await page.locator('.sr-input-field').fill('salinity');
          await page.locator('.sr-input-field').press('Enter');
          await expect(page.locator('.sr-summary')).toContainText('60 files', { timeout: 20_000 });
          await expect(page.locator('.sr-match mark').first()).toBeVisible();
        });
        await shot('graph', async () => {
          await mainScreen(page);
          await command(page, 'graph:open');
          await expect(page.locator('.gr-view:not(.is-local) .gr-status')).toContainText('60 nodes', { timeout: 20_000 });
          await expect(page.locator('.gr-view:not(.is-local) .gr-settling')).toHaveCount(0, { timeout: 30_000 });
          await expect(page.locator('.gr-view:not(.is-local) canvas').first()).toBeVisible();
        });
        await shot('graph-local', async () => {
          await mainScreen(page);
          await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('left', false));
          await command(page, 'graph:open-local');
          const local = page.locator('.gr-view.is-local').first();
          await expect(local).toBeVisible();
          await expect(local.locator('.gr-status')).toContainText('nodes', { timeout: 20_000 });
          await expect(local.locator('.gr-settling')).toHaveCount(0, { timeout: 30_000 });
          await page.waitForTimeout(800);
        });
        // The local graph opened in a split; close it so later screens keep a single pane group.
        await page.evaluate(() => window.__tessera!.commands.execute('workspace:close')).catch(() => undefined);
        await shot('graph-mosaic', async () => {
          if (theme !== 'builtin:mosaic') return false;
          await mainScreen(page);
          await command(page, 'graph:open');
          await expect(page.locator('.gr-view:not(.is-local) .gr-status')).toContainText('60 nodes', { timeout: 20_000 });
          await expect(page.locator('.gr-view:not(.is-local) .gr-settling')).toHaveCount(0, { timeout: 30_000 });
          const toggle = page.locator('.gr-mosaic-toggle button', { hasText: 'Mosaic' });
          if (await toggle.count() === 0) return false;
          await toggle.click();
          await expect(toggle).toHaveAttribute('aria-pressed', 'true');
          // The tiles glide to their cells over the settle duration.
          await page.waitForTimeout(1500);
        });
        await shot('graph-mosaic-zoomed', async () => {
          if (theme !== 'builtin:mosaic') return false;
          const view = page.locator('.gr-view:not(.is-local)').first();
          if (await view.locator('.gr-mosaic-toggle button[aria-pressed="true"]', { hasText: 'Mosaic' }).count() === 0) return false;
          const box = await view.boundingBox();
          if (!box) return false;
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -120);
          await page.waitForTimeout(600);
        });
        await shot('search-wide', async () => {
          await mainScreen(page);
          const widened = await page.evaluate(() => {
            const ws = window.__tessera!.workspace as unknown as { setSidebarWidth?: (side: 'left', width: number) => void };
            if (!ws.setSidebarWidth) return false;
            ws.setSidebarWidth('left', 640);
            return true;
          });
          if (!widened) return false;
          await command(page, 'global-search:open');
          await page.locator('.sr-input-field').fill('salinity');
          await page.locator('.sr-input-field').press('Enter');
          await expect(page.locator('.sr-summary')).toContainText('60 files', { timeout: 20_000 });
          await expect(page.locator('.sr-match mark').first()).toBeVisible();
        });
        await shot('settings', async () => {
          await mainScreen(page);
          await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
          await expect(page.locator('.modal-settings .settings-content-body .settings-tab')).toBeVisible();
        });
        await shot('start', async () => {
          await mainScreen(page);
          await page.evaluate(() => window.__tessera!.settings.flush());
          const reachable = await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
          if (!reachable) return false;
          return page.locator('.start-panel').waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
        });
        expect(failed, 'Screens that failed after the rest of the tour completed').toEqual([]);
      } finally {
        const summary = { theme: label, scheme, directory: SHOTS, written, skipped, failed };
        console.log(`Skin tour summary: ${JSON.stringify(summary, null, 2)}`);
        await info.attach('skin-tour-summary', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });
      }
    });
  }
}
