import { expect, test, waitForTheme } from './harness';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  boot, closeOverlays, command, FOLDERS, kebab, layoutAttrs, MAIN_NOTE, openGraph, openMainNote, pickTheme, readManifest, SECOND_NOTE, settle,
  SKIN_IDS, watchErrors, type Scheme, type SkinId,
} from './skin_acceptance_support';

/*
 * Whole-skin acceptance: each built-in skin is picked in the theme picker, then every layout option its
 * manifest sets is checked by behavior and DOM. The option-level specs (skin_*_layout*.spec.ts) turn one
 * option on at a time with the default theme; this spec checks the skins as a user gets them.
 * Options that need the Electron shell (diffHunks, vibrancy) are covered in tests/e2e-electron/skin_acceptance.spec.ts.
 */

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
test.skip(({ isMobile }) => !!isMobile, 'desktop layouts');
const mosaicCss = readFileSync(join(process.cwd(), 'docs/skins/mosaic/theme.css'), 'utf8');

type Check = (page: Page, ctx: Ctx) => Promise<void>;
interface Ctx {
  skin: SkinId;
  scheme: Scheme;
  manifest: ReturnType<typeof readManifest>;
}

const holdKey = (page: Page) => page.evaluate(() => (window.__tessera!.platform.isApple ? 'Meta' : 'Control'));

async function typeFor(page: Page, ms: number): Promise<void> {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  const end = Date.now() + ms;
  while (Date.now() < end) await page.keyboard.type('a', { delay: 60 });
}

/** Reads the main global graph controller (the renderer's private state is the only place square, ring and colors land). */
const graphView = (page: Page, local = false) => page.locator(`.gr-view${local ? '.is-local' : ':not(.is-local)'}`).first();

async function renderOptions(page: Page, local = false): Promise<{ square?: boolean; ring?: boolean }> {
  return graphView(page, local).evaluate(async (el) => {
    const g = (el as unknown as { __graph: any }).__graph;
    const r = g.renderer;
    if (!r.__spied) {
      const orig = r.render.bind(r);
      r.render = (cam: unknown, o: any) => {
        r.__opts = o;
        return orig(cam, o);
      };
      r.__spied = true;
    }
    g.request();
    for (let i = 0; i < 30 && !r.__opts; i++) await new Promise((res) => setTimeout(res, 50));
    return { square: r.__opts?.square, ring: r.__opts?.ring };
  });
}

async function nodeColors(page: Page): Promise<Record<string, string[]>> {
  return graphView(page).evaluate(async (el) => {
    const g = (el as unknown as { __graph: any }).__graph;
    const r = g.renderer;
    for (let i = 0; i < 60 && !g.model; i++) await new Promise((res) => setTimeout(res, 100));
    let colors: Uint8Array | null = null;
    const orig = r.setNodeStyle.bind(r);
    r.setNodeStyle = (...a: any[]) => {
      colors = a[1];
      return orig(...a);
    };
    g.recolor();
    r.setNodeStyle = orig;
    const out: Record<string, string[]> = {};
    const ids: string[] = g.model.ids;
    ids.forEach((id, i) => {
      const top = id.includes('/') ? id.split('/')[0] : '';
      (out[top] ??= []).push(`${colors![i * 4]},${colors![i * 4 + 1]},${colors![i * 4 + 2]}`);
    });
    return out;
  });
}

/** Every skin shows the same ribbon: the view switcher, with the left sidebar head naming the view instead of tabs. */
async function ribbonCheck(page: Page): Promise<void> {
  await openMainNote(page);
  await expect(page.locator('.ws-ribbon')).toBeVisible();
  const items = await page.locator('.ws-ribbon .ws-ribbon-btn').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ribbonItem));
  expect(items).toEqual(['view:file-explorer', 'view:search', 'view:bookmarks', 'view:tags', 'graph', 'action:home', 'manage']);
  await expect(page.locator('.ws-sidebar.is-left .ws-pane-tabs')).toBeHidden();
  await expect(page.locator('.ws-sidebar.is-left .ws-sidebar-title')).toHaveText('Files');
  await page.locator('.ws-ribbon [data-ribbon-item="manage"]').click();
  await page.getByRole('menuitem', { name: /^Command palette/ }).click();
  await expect(page.locator('.modal-suggest')).toBeVisible();
  await closeOverlays(page);
}

const CHECKS: Record<string, Check> = {
  async margin(page) {
    await openMainNote(page, 'live');
    await expect(page.locator('.md-view[data-margin-wide]')).toHaveCount(1);
    const notes = page.locator('.cm-scroller .skin-margin-note');
    await expect(notes).toHaveCount(1);
    await expect(notes.first()).toContainText('All measurements and organisms in this notebook are fictional');
    const live = await page.evaluate(() => {
      const para = [...document.querySelectorAll('.cm-content .cm-line')].find((l) => l.textContent?.includes('Fine sand collects'))!.getBoundingClientRect();
      const note = document.querySelector('.cm-scroller .skin-margin-note')!.getBoundingClientRect();
      const props = document.querySelector('.lp-properties')!.getBoundingClientRect();
      return { para: { right: para.right, top: para.top, bottom: para.bottom }, note: { left: note.left, top: note.top }, propsLeft: props.left };
    });
    expect(live.note.left, 'live preview: note sits right of the paragraph').toBeGreaterThan(live.para.right);
    expect(live.note.top, 'live preview: note starts beside its paragraph').toBeGreaterThanOrEqual(live.para.top - 4);
    expect(live.note.top).toBeLessThanOrEqual(live.para.bottom + 4);
    expect(live.propsLeft, 'live preview: properties sit in the margin').toBeGreaterThan(live.para.right);

    await openMainNote(page, 'reading');
    const notesR = page.locator('.md-reading .skin-margin-note');
    await expect(notesR).toHaveCount(1);
    await expect(notesR.first()).toContainText('All measurements and organisms in this notebook are fictional');
    const reading = await page.evaluate(() => {
      const para = [...document.querySelectorAll('.md-reading p')].find((p) => p.textContent?.includes('Fine sand collects'))!.getBoundingClientRect();
      const note = document.querySelector('.md-reading .skin-margin-note')!.getBoundingClientRect();
      return { right: para.right, top: para.top, bottom: para.bottom, nl: note.left, nt: note.top };
    });
    expect(reading.nl, 'reading view: note sits right of the paragraph').toBeGreaterThan(reading.right);
    expect(reading.nt).toBeGreaterThanOrEqual(reading.top - 4);
    expect(reading.nt).toBeLessThanOrEqual(reading.bottom + 4);
    await expect(page.locator('.md-rendered .md-footnotes')).toBeHidden();
    await openMainNote(page, 'live');
  },

  async searchResults(page) {
    await openMainNote(page, 'live');
    await command(page, 'global-search:open');
    await page.locator('.sr-input-field').fill('salinity');
    await page.locator('.sr-input-field').press('Enter');
    await expect(page.locator('.sr.is-concordance')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.sr-match .sr-snip-hit').first()).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.sr-snip-num').first()).toBeVisible();
    const lefts = await page.locator('.sr-match .sr-snip-hit').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(lefts.length).toBeGreaterThan(5);
    expect(new Set(lefts).size, 'every hit starts in one column').toBe(1);
    await page.evaluate(() => window.__tessera!.workspace.revealPane('file-explorer'));
  },

  async recede(page) {
    await openMainNote(page, 'live');
    await typeFor(page, 1500);
    await expect(page.locator('html.skin-receded')).toHaveCount(1);
    await page.waitForTimeout(800);
    expect(await page.locator('.ws-status').evaluate((el) => getComputedStyle(el).opacity), 'status bar faded').toBe('0');
    expect(await page.locator('.ws-tab.is-active').evaluate((el) => getComputedStyle(el).opacity), 'active tab stays').toBe('1');
    await page.mouse.move(400, 400);
    await page.mouse.move(420, 420);
    await expect(page.locator('html.skin-receded')).toHaveCount(0);
    await page.waitForTimeout(500);
    expect(await page.locator('.ws-status').evaluate((el) => getComputedStyle(el).opacity), 'chrome restored').not.toBe('0');
  },

  async palette(page) {
    await command(page, 'command-palette:open');
    await expect(page.locator('.modal-suggest .suggest-item').first()).toBeVisible();
    expect(await page.locator('.modal-suggest .sg-row-text').first().evaluate((el) => getComputedStyle(el, '::after').borderBottomStyle), 'dotted leader').toBe('dotted');
    const all = await page.locator('.modal-suggest .suggest-item').count();
    const name = await page.evaluate(() => window.__tessera!.commands.available().find((c) => c.id === 'graph:open')!.name);
    const input = page.locator('.suggest-input');
    await input.fill('graph');
    await expect.poll(() => page.locator('.modal-suggest .suggest-item').count()).toBeLessThan(all);
    const shown = await page.locator('.modal-suggest .suggest-item').allTextContents();
    expect(shown.length).toBeGreaterThan(0);
    for (const t of shown) expect(t.toLowerCase(), 'filtered rows match the query').toContain('graph');
    await input.fill(name);
    await expect(page.locator('.suggest-item.is-selected')).toContainText(name);
    await page.keyboard.press('Enter');
    await expect(page.locator('.modal-suggest')).toHaveCount(0);
    await expect(page.locator('.gr-view:not(.is-local)').first()).toBeVisible({ timeout: 10_000 });
    await command(page, 'workspace:close');
  },

  async focusTile(page) {
    await openMainNote(page, 'live');
    await page.locator('.cm-content').click();
    await expect(page.locator('.ws-group[data-focus-within="true"]')).toHaveCount(1);
    expect(await page.locator('.cm-editor.cm-focused .cm-scroller').evaluate((el) => getComputedStyle(el, '::after').content), 'caret tile').toBe('""');
    await page.locator('.fx-list').focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('[data-focus-within="true"]')).toHaveCount(1);
    await expect(page.locator('.ws-sidebar.is-left[data-focus-within="true"]'), 'tile follows focus to the sidebar').toHaveCount(1);
    await page.locator('.cm-content').click();
    await expect(page.locator('.ws-group[data-focus-within="true"]'), 'and back to the editor').toHaveCount(1);
  },

  async statusBar(page) {
    await openMainNote(page, 'live');
    const status = page.locator('.ws-status');
    await expect(status.locator('[data-item="readout:cursor"]')).toContainText(/Ln \d+ Col \d+/);
    for (const [item, text] of [['selection', 'selected'], ['links', 'links'], ['saved', 'saved']] as const) {
      await expect(status.locator(`[data-item="readout:${item}"]`)).toContainText(text);
    }
    await page.locator('.cm-content').click();
    const lineOf = (start: string) =>
      page.evaluate((t) => {
        const ed = window.__tessera!.workspace.activeEditor()!;
        return [...Array(ed.lineCount()).keys()].find((i) => ed.getLine(i).startsWith(t))!;
      }, start);
    const place = async (line: number, ch: number) => {
      await page.evaluate(([l, c]) => window.__tessera!.workspace.activeEditor()!.setCursor({ line: l, ch: c }), [line, ch] as const);
      await expect(status.locator('[data-item="readout:cursor"]')).toContainText(`Ln ${line + 1} Col ${ch + 1}`);
    };
    await place(await lineOf('The tide pool at'), 4);
    await place(await lineOf('Fine sand'), 9);
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' x', { delay: 40 });
    await expect(status.locator('[data-item="readout:latency"]')).toContainText(/key to paint \d+ ms/);
    await page.keyboard.press('ControlOrMeta+z');
  },

  async keyLegends(page) {
    await openMainNote(page, 'live');
    expect(await page.locator('.ws-tab .ws-tab-title').first().evaluate((el) => getComputedStyle(el, '::before').content)).toContain('counter(skin-tab)');
    const key = await holdKey(page);
    await page.keyboard.down(key);
    await expect(page.locator('.skin-legends .skin-legend').first()).toBeVisible({ timeout: 2000 });
    expect(await page.locator('.skin-legend').count()).toBeGreaterThan(2);
    await page.keyboard.up(key);
    await expect(page.locator('.skin-legends')).toHaveCount(0);
  },

  async rulers(page) {
    await openMainNote(page, 'live');
    await expect(page.locator('.skin-col-scale')).toBeVisible();
    const headings = (await page.evaluate((p) => window.__tessera!.vault.read(p), MAIN_NOTE)).split('\n').filter((l) => /^#{1,6} /.test(l));
    const ticks = page.locator('.skin-heading-ruler .skin-heading-tick');
    await expect(ticks).toHaveCount(headings.length);
    const ys = await ticks.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    for (let i = 1; i < ys.length; i++) expect(ys[i], 'ticks run in document order').toBeGreaterThan(ys[i - 1]);
    await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      const n = [...Array(ed.lineCount()).keys()].find((i) => ed.getLine(i).startsWith('The tide pool at'))!;
      ed.focus();
      ed.setCursor({ line: n, ch: 30 });
    });
    await page.waitForTimeout(300);
    const mark = await page.evaluate(() => ({ mark: document.querySelector('.skin-col-scale-mark')!.getBoundingClientRect().left, caret: document.querySelector('.cm-cursor')?.getBoundingClientRect().left ?? null }));
    expect(Math.abs(mark.mark - mark.caret!), 'scale mark sits at the caret column').toBeLessThan(4);
    // A tick moves the caret to its heading.
    // Crowded rulers thin their ticks; a thinned tick takes no pointer, so click one that is drawn.
    const quiet = await ticks.evaluateAll((els) => els.map((e) => e.hasAttribute('data-quiet')));
    const target = quiet.findIndex((q, i) => !q && i >= 8);
    expect(target, 'a drawn tick exists past the first screen').toBeGreaterThan(-1);
    await ticks.nth(target).click();
    await page.waitForTimeout(300);
    const at = await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      return ed.getLine(ed.getCursor().line);
    });
    expect(at, 'clicking a tick puts the caret on the heading').toBe(headings[target]);
    const top = await page.evaluate((text) => {
      const el = [...document.querySelectorAll('.cm-line')].find((l) => l.classList.contains('cm-activeLine') || l.textContent?.replace(/^#+ /, '').trim() === text);
      return el ? el.getBoundingClientRect().top - document.querySelector('.cm-scroller')!.getBoundingClientRect().top : null;
    }, headings[target].replace(/^#+ /, ''));
    expect(top, 'and scrolls it into view').not.toBeNull();
    expect(top!).toBeGreaterThanOrEqual(0);
    expect(top!).toBeLessThan(200);
    await page.locator('.cm-scroller').evaluate((el) => (el.scrollTop = 0));
  },

  async folderColor(page, { skin }) {
    await openMainNote(page, 'live');
    const rows = FOLDERS.map((f) => page.locator(`.fx-row[data-path="${f}"]`));
    const glazes: string[] = [];
    const icons: string[] = [];
    for (let i = 0; i < FOLDERS.length; i++) {
      await expect(rows[i]).toHaveAttribute('data-glaze', /\d+/, { timeout: 10_000 });
      glazes.push((await rows[i].getAttribute('data-glaze'))!);
      icons.push(await rows[i].locator('.fx-icon').evaluate((el) => getComputedStyle(el).backgroundColor));
    }
    expect(new Set(glazes).size, `distinct glaze per folder: ${glazes}`).toBe(FOLDERS.length);
    expect(new Set(icons).size, `distinct painted color per folder: ${icons}`).toBe(FOLDERS.length);
    // Tabs: the active tab takes its folder's glaze, and another folder's note takes another.
    await expect(page.locator('.ws-tab.is-active')).toHaveAttribute('data-glaze', glazes[0]);
    await openMainNote(page, 'live', SECOND_NOTE);
    await expect(page.locator('.ws-tab.is-active')).toHaveAttribute('data-glaze', glazes[1]);
    const tabIcon = (path: string) => page.evaluate(() => getComputedStyle(document.querySelector('.ws-tab.is-active .ws-tab-icon')!).backgroundColor);
    const c1 = await tabIcon(SECOND_NOTE);
    await openMainNote(page, 'live');
    const c0 = await tabIcon(MAIN_NOTE);
    expect(c0, 'tab icons of different folders are painted differently').not.toBe(c1);
    await openMainNote(page, 'live', SECOND_NOTE);
    // Graph: nodes of one folder share a color and folders differ.
    await openGraph(page);
    const byFolder = await nodeColors(page);
    const dominant = FOLDERS.map((f) => {
      const counts = new Map<string, number>();
      for (const c of byFolder[f] ?? []) counts.set(c, (counts.get(c) ?? 0) + 1);
      return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    });
    expect(dominant.every(Boolean), `every folder has graph nodes: ${JSON.stringify(Object.keys(byFolder))}`).toBe(true);
    expect(new Set(dominant).size, `distinct graph color per folder (${skin}): ${dominant}`).toBe(FOLDERS.length);
    await command(page, 'workspace:close');
  },

  async graphNodes(page, { manifest }) {
    await openGraph(page);
    const want = manifest.tessera.layout.graphNodes;
    await expect(page.locator('.gr-view:not(.is-local) .gr-stage')).toHaveAttribute('data-nodes', want);
    const opts = await renderOptions(page);
    if (want === 'square') expect(opts.square, 'renderer draws squares').toBe(true);
    if (want === 'ring') {
      expect(opts.ring, 'renderer draws rings').toBe(true);
      expect(opts.square).toBeFalsy();
    }
    await command(page, 'workspace:close');
  },

  async graphMosaic(page) {
    await openGraph(page);
    const toggle = page.locator('.gr-view:not(.is-local) .gr-mosaic-toggle');
    await expect(toggle).toBeVisible();
    await expect(toggle.getByRole('button', { name: 'Web' })).toHaveAttribute('aria-pressed', 'true');
    const isMosaic = () => page.locator('.gr-view:not(.is-local)').first().evaluate((el) => (el as unknown as { __graph: { isMosaic: boolean } }).__graph.isMosaic);
    expect(await isMosaic()).toBe(false);
    await toggle.getByRole('button', { name: 'Mosaic' }).click();
    await expect.poll(isMosaic).toBe(true);
    await expect(toggle.getByRole('button', { name: 'Mosaic' })).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(1200);
    await toggle.getByRole('button', { name: 'Web' }).click();
    await expect.poll(isMosaic).toBe(false);
    await expect(toggle.getByRole('button', { name: 'Web' })).toHaveAttribute('aria-pressed', 'true');
    await command(page, 'workspace:close');
  },

  async graphRings(page) {
    await openMainNote(page, 'live');
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('left', false));
    await command(page, 'graph:open-local');
    const local = graphView(page, true);
    await expect(local).toBeVisible();
    await expect(local.locator('.gr-status')).toContainText('nodes', { timeout: 20_000 });
    await expect(local.locator('.gr-settling')).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => local.evaluate((el) => (el as unknown as { __graph: { ringCount: number } }).__graph.ringCount)).toBeGreaterThan(0);
    await page.evaluate(() => window.__tessera!.commands.execute('workspace:close'));
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('left', true));
  },

  async startScreen() {
    // Checked after the main screens, in startScreenChecks.
  },
  async diffHunks() {
    // Needs a git repository: covered by the Electron acceptance spec.
  },
  async vibrancy() {
    // Native macOS call: covered by the Electron acceptance spec.
  },
};

const NO_BROWSER_CHECK = new Set(['diffHunks', 'vibrancy']);

async function noHorizontalOverflow(page: Page, screen: string): Promise<void> {
  const o = await page.evaluate(() => {
    const doc = document.documentElement;
    const wide = [...document.querySelectorAll('.ws-root, body, .modal-settings, .modal-container')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === 'visible').map((e) => e.className || e.tagName);
    return { doc: doc.scrollWidth - window.innerWidth, body: document.body.scrollWidth - window.innerWidth, wide };
  });
  expect(o, `no horizontal overflow on ${screen}`).toEqual({ doc: 0, body: 0, wide: [] });
}

async function fontChecks(page: Page, { manifest }: Ctx): Promise<void> {
  await openMainNote(page, 'live');
  // Bring the code block and a heading into view so the mono and heading faces are in use.
  await page.evaluate(() => {
    const ed = window.__tessera!.workspace.activeEditor()!;
    const n = [...Array(ed.lineCount()).keys()].find((i) => ed.getLine(i).startsWith('const depths'))!;
    ed.setCursor({ line: n, ch: 0 });
  });
  await page.waitForTimeout(300);
  await settle(page);
  for (const family of manifest.tessera.fonts ?? []) {
    const r = await page.evaluate(async (name) => {
      const first = (v: string) => v.split(',')[0].trim().replace(/^["']|["']$/g, '');
      const faces = [...document.fonts].filter((f) => f.family.replace(/^["']|["']$/g, '') === name);
      const used = [...document.querySelectorAll<HTMLElement>('body *')].some((e) => {
        const rect = e.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && first(getComputedStyle(e).fontFamily) === name && (e.textContent ?? '').trim().length > 0;
      });
      return { declared: faces.length, loaded: faces.filter((f) => f.status === 'loaded').length, used };
    }, family);
    expect(r.declared, `@font-face for ${family}`).toBeGreaterThan(0);
    expect(r.loaded, `${family} loaded`).toBeGreaterThan(0);
    expect(r.used, `visible text renders in ${family} (computed font-family)`).toBe(true);
  }
}

async function accentCheck(page: Page, { scheme, skin }: Ctx): Promise<void> {
  await openMainNote(page, 'reading');
  const css = skin === 'mosaic' ? mosaicCss : (await page.locator('style#tessera-theme').textContent()) ?? '';
  const block = new RegExp(`(?:^|\\})\\s*\\.theme-${scheme}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const declared = new Map([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()] as const));
  // The theme's :root rules hold the derived tokens (for example --accent from --accent-h); resolve through both.
  for (const m of css.matchAll(/(--[\w-]+):\s*([^;}]+)[;}]/g)) if (!declared.has(m[1])) declared.set(m[1], m[2].trim());
  const resolve = (v: string, depth = 0): string => (depth > 8 ? v : v.replace(/var\((--[\w-]+)\)/g, (_, n) => resolve(declared.get(n) ?? '', depth + 1)));
  const want = resolve(declared.get('--accent') ?? '');
  expect(want, 'skin declares --accent').toBeTruthy();
  const r = await page.evaluate((d) => {
    const rgb = (v: string) => {
      const c = document.createElement('canvas').getContext('2d')!;
      c.fillStyle = '#000';
      c.fillStyle = v;
      c.fillRect(0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3).join(',');
    };
    const cs = getComputedStyle(document.body);
    const links = [...document.querySelectorAll('.md-reading a.internal-link')].map((a) => rgb(getComputedStyle(a).color));
    return { accent: rgb(cs.getPropertyValue('--accent').trim()), want: rgb(d), textAccent: rgb(cs.getPropertyValue('--text-accent').trim()), links: [...new Set(links)] };
  }, want);
  expect(r.accent, 'computed --accent is the skin value').toBe(r.want);
  expect(r.links, 'links render in --text-accent').toEqual([r.textAccent]);
  await openMainNote(page, 'live');
}

/** Every custom property on <body>, to compare the default theme before and after a skin. */
const tokenSnapshot = (page: Page) =>
  page.evaluate(() => {
    const cs = getComputedStyle(document.body);
    const out: Record<string, string> = {};
    for (let i = 0; i < cs.length; i++) {
      const n = cs[i];
      if (n.startsWith('--')) out[n] = cs.getPropertyValue(n).trim();
    }
    return out;
  });

const SKIN_DOM = '[class*="skin-"]:not(.skin-vault-title, .skin-vault-title *), [data-glaze], [data-glaze-pos], [data-glaze-top], [data-margin-wide], [data-focus-within], [data-item^="readout:"], .sr.is-concordance, .sr-snip-num, .start-mosaic, [data-layout-option-applied]';

async function expectNoSkinTraces(page: Page, defaults: Record<string, string>, label: string): Promise<void> {
  expect(await layoutAttrs(page), `${label}: no data-layout-* attributes`).toEqual({});
  await expect(page.locator('.skin-vault-title')).toBeHidden();
  const dom = await page.evaluate((sel) => [...document.querySelectorAll(sel)].map((e) => `${e.tagName.toLowerCase()}.${e.className}`), SKIN_DOM);
  expect(dom, `${label}: no skin DOM`).toEqual([]);
  expect(await page.evaluate(() => [...document.documentElement.classList].filter((c) => /^(skin-|has-vibrancy)/.test(c))), `${label}: no skin classes on <html>`).toEqual([]);
  expect(((await page.locator('style#tessera-theme').textContent()) ?? '').length, `${label}: theme stylesheet empty`).toBe(0);
  const now = await tokenSnapshot(page);
  // Skin stylesheets that load lazily stay loaded and declare their own tokens at their default values; only tokens the default theme had are compared.
  const diff = Object.keys(defaults).filter((k) => defaults[k] !== now[k]).map((k) => `${k}: ${defaults[k]} -> ${now[k]}`);
  expect(diff, `${label}: default tokens`).toEqual([]);
}

/** Start screen of the skin, from the open vault; ends by reopening the vault. */
async function startScreenChecks(page: Page, ctx: Ctx, defaults: Record<string, string>): Promise<void> {
  const { skin, scheme, manifest } = ctx;
  const variant = manifest.tessera.layout.startScreen;
  await openMainNote(page, 'live');
  await page.evaluate(() => window.__tessera!.settings.flush());
  const modKey = await holdKey(page);
  // The mosaic summary of the open vault is written five seconds after it opens with the layout on.
  if (variant === 'mosaic') await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('tessera:vault-mosaic:')).length), { timeout: 15_000 }).toBe(1);
  await command(page, 'app:switch-vault');
  await page.locator('.start-vault[data-vault]').waitFor({ state: 'visible', timeout: 10_000 });
  await expect(page.locator('html')).toHaveAttribute('data-layout-start-screen', variant);
  await settle(page);
  if (variant === 'mosaic') await expect(page.locator('html')).toHaveAttribute('data-theme-mosaic', '');
  else await expect(page.locator('#tessera-start-theme')).toBeAttached();
  // Colors: the skin's own tokens reach the start screen.
  const colors = await page.evaluate(() => {
    const rgb = (v: string) => {
      const c = document.createElement('canvas').getContext('2d')!;
      c.fillStyle = v;
      c.fillRect(0, 0, 1, 1);
      return [...c.getImageData(0, 0, 1, 1).data].join(',');
    };
    let bg = 'none';
    for (let e: Element | null = document.querySelector('.start-panel'); e; e = e.parentElement) {
      const b = getComputedStyle(e).backgroundColor;
      if (b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') {
        bg = rgb(b);
        break;
      }
    }
    const start = getComputedStyle(document.querySelector('.start')!);
    const surfaces = ['--bg-primary', '--bg-secondary', '--bg-tertiary', '--sidebar-bg', '--tile-bg'].map((n) => rgb(start.getPropertyValue(n).trim() || 'transparent'));
    return { bg, surfaces, token: rgb(start.getPropertyValue('--bg-primary').trim() || 'transparent') };
  });
  const css = variant === 'mosaic' ? mosaicCss : (await page.locator('style#tessera-start-theme').textContent()) ?? '';
  const block = new RegExp(`(?:^|\\})\\s*\\.theme-${scheme}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  const declared = /--bg-primary:\s*([^;]+);/.exec(block)?.[1].trim();
  expect(declared, 'start theme declares --bg-primary').toBeTruthy();
  const want = await page.evaluate((d) => {
    const c = document.createElement('canvas').getContext('2d')!;
    c.fillStyle = d;
    c.fillRect(0, 0, 1, 1);
    return [...c.getImageData(0, 0, 1, 1).data].join(',');
  }, declared!);
  expect(colors.token, 'start screen has the skin --bg-primary').toBe(want);
  expect(colors.surfaces, 'the start screen is painted in one of the skin surface colors').toContain(colors.bg);

  // Layouts that print no shortcuts do not render the keycaps at all.
  const keysVisible = (await page.locator('.start-keys').count()) > 0 && (await page.locator('.start-keys').first().evaluate((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0));

  if (variant === 'title-page') {
    const title = await page.locator('.start-title').evaluate((el) => ({ size: parseFloat(getComputedStyle(el).fontSize), family: getComputedStyle(el).fontFamily }));
    expect(title.family, 'title set in the skin text font').toContain(manifest.tessera.fonts![0]);
    expect(title.size, 'title page title is large').toBeGreaterThan(36);
    expect(keysVisible, 'shortcuts are printed on the title page').toBe(true);
    await expect(page.locator('.start-key').first()).toBeVisible();
  }
  if (variant === 'console') {
    expect(keysVisible, 'shortcuts are printed on the console').toBe(true);
    await expect(page.locator('.start-readout')).toBeVisible();
    await expect(page.locator('.start-readout dt', { hasText: 'Version' })).toBeVisible();
    const brand = await page.evaluate(() => {
      const b = document.querySelector('.start-brand')!.getBoundingClientRect();
      const a = document.querySelector('.start-actions')!.getBoundingClientRect();
      return { brandRight: b.right, actionsLeft: a.left };
    });
    expect(brand.actionsLeft, 'console splits brand half and action column').toBeGreaterThanOrEqual(brand.brandRight - 1);
  }
  if (variant === 'mosaic') {
    expect(keysVisible, 'mosaic start screen prints no shortcuts').toBe(false);
    await expect(page.locator('.start-mosaic i').first()).toBeVisible({ timeout: 10_000 });
    const tiles = await page.locator('.start-mosaic i').evaluateAll((els) => {
      const byGroup = new Map<string, string>();
      for (const e of els as HTMLElement[]) byGroup.set(e.dataset.g!, getComputedStyle(e).backgroundColor);
      return [...byGroup.entries()];
    });
    expect(tiles.length, 'mosaic tiles for each folder').toBeGreaterThanOrEqual(FOLDERS.length);
    expect(new Set(tiles.map((t) => t[1])).size, 'tile colors differ by folder').toBe(tiles.length);
    await expect(page.locator('.start-vault-tile').first()).toBeHidden();
  }

  // Create vault opens its prompt by click, and by key only where shortcuts are shown.
  const primary = page.locator('.start-primary');
  await expect(primary).toContainText('Create new vault');
  await primary.click();
  await expect(page.locator('.modal-title', { hasText: 'New vault' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal-title', { hasText: 'New vault' })).toHaveCount(0);
  await page.locator('.start-panel').click({ position: { x: 4, y: 4 } });
  await page.keyboard.press(`${modKey}+n`);
  const opened = await page.locator('.modal-title', { hasText: 'New vault' }).waitFor({ timeout: 1000 }).then(() => true, () => false);
  expect(opened, `${modKey}+N ${keysVisible ? 'opens' : 'does nothing on'} the ${variant} start screen`).toBe(keysVisible);
  await closeOverlays(page);

  // Reopen the vault: the skin is still there.
  await page.locator('.start-vault[data-vault]').first().click();
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await settle(page);
  expect(await layoutAttrs(page), `${skin}: layout back after reopening the vault`).toEqual(Object.fromEntries(Object.entries(manifest.tessera.layout).map(([k, v]) => [kebab(k), v])));
  await expect(page.locator('#tessera-start-theme')).toHaveCount(0);
}

async function overrideChecks(page: Page, { manifest, skin }: Ctx): Promise<void> {
  const key = Object.keys(manifest.tessera.layout).find((k) => ['margin', 'rulers', 'folderColor'].includes(k))!;
  const gone = { margin: '.skin-margin-note', rulers: '.skin-col-scale', folderColor: '[data-glaze]' }[key]!;
  await openMainNote(page, 'live');
  await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
  const select = page.locator(`[data-layout-option="${key}"] select`);
  await select.waitFor({ state: 'visible' });
  await expect(select.locator('option').first()).toContainText(`Theme setting (${manifest.tessera.layout[key]})`);
  const off = await select.locator('option').evaluateAll((os, cur) => os.map((o) => (o as HTMLOptionElement).value).find((v) => v && v !== cur)!, manifest.tessera.layout[key]);
  await select.selectOption(off);
  await expect.poll(() => layoutAttrs(page)).not.toHaveProperty(kebab(key));
  await expect(page.locator(gone), `${skin}: ${key} override turns its DOM off`).toHaveCount(0);
  await select.selectOption('');
  await expect.poll(() => layoutAttrs(page)).toHaveProperty(kebab(key), manifest.tessera.layout[key]);
  await closeOverlays(page);
  await expect(page.locator(gone).first(), `${skin}: ${key} DOM returns with the theme default`).toBeAttached({ timeout: 10_000 });
}

for (const skin of SKIN_IDS) {
  for (const scheme of ['light', 'dark'] as const) {
    test(`${skin} ${scheme}: skin acceptance`, async ({ app: page }) => {
      test.setTimeout(180_000);
      page.setDefaultTimeout(15_000);
      const errors = watchErrors(page);
      const manifest = readManifest(skin);
      const ctx: Ctx = { skin, scheme, manifest };
      const failures: string[] = [];
      const check = async (name: string, fn: () => Promise<void>) => {
        try {
          await test.step(name, fn);
        } catch (e) {
          failures.push(`${name}: ${(e as Error).message.split('\n').slice(0, 40).join(' | ').slice(0, 2500)}`);
          await page.screenshot({ path: test.info().outputPath(`failed-${name.replace(/\W+/g, '-')}.png`) }).catch(() => undefined);
          await closeOverlays(page).catch(() => undefined);
        }
      };

      await boot(page, scheme);
      await openMainNote(page, 'live');
      const defaults = await tokenSnapshot(page);
      expect(Object.keys(defaults).length, 'token snapshot sees custom properties').toBeGreaterThan(50);
      expect(await layoutAttrs(page)).toEqual({});

      await check('pick skin in the theme picker', () => pickTheme(page, `builtin:${skin}`));
      await check('layout attributes match the manifest', async () =>
        expect(await layoutAttrs(page)).toEqual(Object.fromEntries(Object.entries(manifest.tessera.layout).map(([k, v]) => [kebab(k), v]))));

      await check('fonts loaded and in use', () => fontChecks(page, ctx));
      await check('accent token applied', () => accentCheck(page, ctx));
      await check('ribbon is the view switcher', () => ribbonCheck(page));

      const order = ['margin', 'rulers', 'statusBar', 'keyLegends', 'focusTile', 'folderColor', 'searchResults', 'palette', 'graphNodes', 'graphMosaic', 'graphRings', 'recede'];
      const keys = Object.keys(manifest.tessera.layout);
      for (const key of keys) {
        if (!(key in CHECKS)) failures.push(`${key}: the manifest sets this option and the acceptance spec has no check for it`);
      }
      for (const key of order.filter((k) => keys.includes(k) && !NO_BROWSER_CHECK.has(k))) {
        await check(`option ${key}`, () => CHECKS[key](page, ctx));
        if (key === 'searchResults') await check('no overflow: search', () => noHorizontalOverflow(page, 'search'));
        if (key === 'palette') {
          await command(page, 'command-palette:open');
          await check('no overflow: palette', () => noHorizontalOverflow(page, 'palette'));
          await closeOverlays(page);
        }
      }
      await check('no overflow: main', async () => {
        await openMainNote(page, 'live');
        await noHorizontalOverflow(page, 'main');
      });
      await check('no overflow: graph', async () => {
        await openGraph(page);
        await noHorizontalOverflow(page, 'graph');
        await command(page, 'workspace:close');
      });
      await check('no overflow: settings', async () => {
        await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
        await page.waitForSelector('.settings-tab');
        await noHorizontalOverflow(page, 'settings');
        await closeOverlays(page);
      });

      await check('settings layout override works under the skin', () => overrideChecks(page, ctx));

      await check('a reload keeps the skin', async () => {
        await page.evaluate(() => window.__tessera!.settings.flush());
        await page.reload();
        await page.waitForSelector('.ws-root', { timeout: 20_000 });
        await page.waitForFunction(() => !!window.__tessera);
        await settle(page);
        expect(await layoutAttrs(page)).toEqual(Object.fromEntries(Object.entries(manifest.tessera.layout).map(([k, v]) => [kebab(k), v])));
        expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.themeName)).toBe(`builtin:${skin}`);
        await waitForTheme(page, `builtin:${skin}`);
        await accentCheck(page, ctx);
      });

      await check('start screen', () => startScreenChecks(page, ctx, defaults));

      await check('switching skins leaves no trace of the previous one', async () => {
        const others = SKIN_IDS.filter((s) => s !== skin);
        for (const other of [...others, ...others.slice().reverse()]) {
          await pickTheme(page, `builtin:${other}`);
          expect(await layoutAttrs(page)).toEqual(Object.fromEntries(Object.entries(readManifest(other).tessera.layout).map(([k, v]) => [kebab(k), v])));
        }
        await pickTheme(page, `builtin:${skin}`);
        await pickTheme(page, '');
        await openMainNote(page, 'live');
        await page.mouse.move(700, 450);
        await expectNoSkinTraces(page, defaults, 'default theme after skins');
      });

      const seen = await errors();
      if (seen.length) failures.push(`console errors or unhandled rejections: ${seen.join(' || ')}`);
      expect(failures, `${skin} ${scheme} acceptance failures`).toEqual([]);
    });
  }
}
