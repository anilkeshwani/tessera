import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ORIGIN } from './harness';

/** Shared setup for the skin acceptance, contrast and typing latency specs: a synthetic vault, skin picking, collectors. */

export const SKIN_IDS = ['editorial', 'instrument', 'mosaic'] as const;
export type SkinId = (typeof SKIN_IDS)[number];
export type Scheme = 'light' | 'dark';

export interface Manifest {
  name: string;
  tessera: { fonts: string[]; layout: Record<string, string> };
}

export function readManifest(id: SkinId): Manifest {
  return JSON.parse(readFileSync(join(process.cwd(), 'docs/skins', id, 'manifest.json'), 'utf8')) as Manifest;
}

export const kebab = (key: string): string => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

export const FOLDERS = ['Fieldwork', 'Habitats', 'Methods', 'Questions'];
const SUBJECTS = ['Glass basin', 'Copper shelf', 'Moon inlet', 'Ribbon channel', 'Quiet ledge'];
export const MAIN_NOTE = 'Fieldwork/Glass basin field journal.md';
export const SECOND_NOTE = 'Habitats/Copper shelf habitats.md';
export const VAULT_ID = 'skin-acceptance-lantern-shoal';

function notePath(folder: number, n: number): string {
  return folder === 0 && n === 0 ? MAIN_NOTE : `${FOLDERS[folder]}/${SUBJECTS[n]} ${FOLDERS[folder].toLowerCase()}.md`;
}

/** An invented notebook: four folders of five notes, each with properties, tags, a footnote, links and several headings. */
export function notebook(): Record<string, string> {
  const files: Record<string, string> = {};
  for (let f = 0; f < FOLDERS.length; f++) {
    for (let n = 0; n < SUBJECTS.length; n++) {
      const p = notePath(f, n);
      const title = p.split('/').pop()!.slice(0, -3);
      const links = [notePath(f, (n + 1) % 5), notePath((f + 1) % 4, n), MAIN_NOTE]
        .filter((x) => x !== p)
        .map((x) => `[[${x.slice(0, -3)}]]`)
        .join(' and ');
      files[p] = `---
tags: [tide-pool, ${FOLDERS[f].toLowerCase()}]
status: observing
site: ${SUBJECTS[n]}
salinity: ${29 + n}
survey: 2042-06-${String(n + 10).padStart(2, '0')}
---
# ${title}

The tide pool at ${SUBJECTS[n]} holds a shallow ribbon of clear water. This invented notebook follows the pools of Lantern Shoal. #field-notes #water/salinity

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

\`\`\`ts
const depths = [12, 10, 9];
const mean = depths.reduce((sum, depth) => sum + depth, 0) / depths.length;
\`\`\`

### Open questions

Does the salinity reading change with the moon?

[^sample]: All measurements and organisms in this notebook are fictional.
`;
    }
  }
  files[MAIN_NOTE] += Array.from({ length: 18 }, (_, i) => `
## Survey interval ${i + 1}

The tide pool changes slowly beneath the glassy surface. A narrow band of foam marks the previous waterline, and the salinity reading belongs beside the depth record so the next survey can compare the same patch of water.
`).join('');
  return files;
}

/** Seeds one browser vault in OPFS (so demo notes stay out of the graph and search) and opens the app on it. */
export async function boot(page: Page, scheme: Scheme): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __rejections: string[] };
    w.__rejections = [];
    window.addEventListener('unhandledrejection', (e) => w.__rejections.push(String(e.reason?.stack ?? e.reason)));
  });
  await page.emulateMedia({ colorScheme: scheme });
  await page.route(`${ORIGIN}/__skin_seed`, (route) => route.fulfill({ body: '<!doctype html><title>Skin seed</title>', contentType: 'text/html' }));
  await page.goto(`${ORIGIN}/__skin_seed`);
  await page.evaluate(
    async ([files, id]) => {
      const top = await navigator.storage.getDirectory();
      const vaults = await top.getDirectoryHandle('vaults', { create: true });
      const root = await vaults.getDirectoryHandle(id, { create: true });
      for (const [path, text] of Object.entries(files)) {
        const [folder, name] = path.split('/');
        const dir = await root.getDirectoryHandle(folder, { create: true });
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await w.write(text);
        await w.close();
      }
      localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id, name: 'Lantern Shoal notebook', lastOpened: 0 }], lastOpenedId: id }));
    },
    [notebook(), VAULT_ID] as const,
  );
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
  await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
}

/** Waits until fonts are loaded and the theme stylesheet and layout attributes stop changing. */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const signature = () =>
      JSON.stringify([
        ...Array.from(document.documentElement.attributes)
          .filter((a) => a.name.startsWith('data-layout-') || a.name === 'class')
          .map((a) => [a.name, a.value])
          .sort(),
        document.getElementById('tessera-theme')?.textContent,
      ]);
    let previous = signature();
    let quietSince = performance.now();
    const deadline = quietSince + 10_000;
    while (performance.now() < deadline) {
      await document.fonts.ready;
      await new Promise((r) => setTimeout(r, 100));
      const next = signature();
      if (next !== previous || document.fonts.status !== 'loaded') quietSince = performance.now();
      previous = next;
      if (performance.now() - quietSince >= 600) return;
    }
    throw new Error('Fonts or skin layout did not settle');
  });
}

export const layoutAttrs = (page: Page): Promise<Record<string, string>> =>
  page.evaluate(() => Object.fromEntries([...document.documentElement.attributes].filter((a) => a.name.startsWith('data-layout-')).map((a) => [a.name.slice(12), a.value])));

/** Picks a theme card in the settings theme picker, as a user does, then closes settings. */
export async function pickTheme(page: Page, key: '' | `builtin:${SkinId}`): Promise<void> {
  await page.evaluate(() => window.__tessera!.ui.openSettings('themes'));
  const card = page.locator(`.cz-item[data-theme-key="${key}"] .cz-card`);
  await card.waitFor({ state: 'visible' });
  await card.click();
  await expect(page.locator(`.cz-item[data-theme-key="${key}"]`)).toHaveClass(/is-active|is-selected|active/, { timeout: 5000 }).catch(() => undefined);
  const expected = key ? readManifest(key.slice(8) as SkinId).tessera.layout : {};
  await expect.poll(() => layoutAttrs(page), { timeout: 10_000 }).toEqual(Object.fromEntries(Object.entries(expected).map(([k, v]) => [kebab(k), v])));
  await page.waitForFunction((k) => ((document.getElementById('tessera-theme')?.textContent ?? '').length > 100) === !!k, key);
  await closeOverlays(page);
  await settle(page);
}

const OVERLAYS = '.modal-settings, .modal-container, .modal-layer, .suggest-input';

/** Closes dialogs and the palette; a click on the page first gives Escape a focused target. */
export async function closeOverlays(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt++) {
    if ((await page.locator(OVERLAYS).count()) === 0) return;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    if (attempt === 2) await page.mouse.click(720, 880).catch(() => undefined);
  }
  await expect(page.locator(OVERLAYS)).toHaveCount(0);
}

export async function command(page: Page, id: string): Promise<void> {
  expect(await page.evaluate((key) => window.__tessera!.commands.execute(key), id), `command ${id} exists`).toBe(true);
}

export async function openMainNote(page: Page, mode: 'live' | 'reading' = 'live', path = MAIN_NOTE): Promise<void> {
  await closeOverlays(page);
  await page.evaluate(
    async ([p, m]) => {
      const app = window.__tessera!;
      await app.workspace.openFile(p, { state: { mode: m, scroll: 0, cursor: 0 } });
      app.workspace.revealPane('file-explorer');
      app.workspace.toggleSidebar('right', false);
    },
    [path, mode] as const,
  );
  await page.waitForSelector(mode === 'reading' ? '.md-view[data-mode="reading"] .md-reading .md-section:not(.is-empty)' : '.md-view[data-mode="live"] .cm-content');
  await page.waitForTimeout(400);
}

/** Console errors and unhandled rejections seen so far. */
export function watchErrors(page: Page): () => Promise<string[]> {
  const seen: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') seen.push(`console.error: ${m.text()} @ ${m.location().url}`);
  });
  return async () => [...seen, ...(await page.evaluate(() => (window as unknown as { __rejections?: string[] }).__rejections ?? []).catch(() => [])).map((r) => `unhandledrejection: ${r}`)];
}

/** Opens the global graph and waits for it to settle. */
export async function openGraph(page: Page): Promise<void> {
  await command(page, 'graph:open');
  const view = page.locator('.gr-view:not(.is-local)').first();
  await expect(view.locator('.gr-status')).toContainText('nodes', { timeout: 20_000 });
  await expect(view.locator('.gr-settling')).toHaveCount(0, { timeout: 30_000 });
  await expect(view.locator('canvas').first()).toBeVisible();
}
