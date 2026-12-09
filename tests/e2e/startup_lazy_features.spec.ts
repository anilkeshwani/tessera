import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// Startup cost. The shell, the file explorer and one Markdown note load at startup; the lazy
// features (panes, Bases, canvas, graph, sync, workflow, plugins) load on first use. These specs
// check the entry chunk budget, that no lazy implementation loads before the layout is restored,
// and that every lazy view, pane and settings tab opens from a cold start.

const DIST = process.env.TESSERA_DIST ?? join(process.cwd(), 'dist');

test('the entry chunk stays within its size budget', async ({}, info) => {
  test.skip(info.project.name !== 'desktop', 'a build property, checked once');
  // The script exits non-zero and prints each exceeded budget.
  const out = execFileSync('node', ['scripts/check_bundle_budget.mjs', DIST, '--json'], { encoding: 'utf8' });
  const result = JSON.parse(out) as { entry: { raw: number; gzip: number }; errors: string[] };
  expect(result.errors).toEqual([]);
  expect(result.entry.raw).toBeGreaterThan(50_000);
  // Mosaic is the default theme, so its skin loads in the entry chunk (about 1,200 gzip bytes).
  expect(result.entry.gzip).toBeLessThanOrEqual(113_500);
});

/** Strings that appear only in the lazy implementation chunks, not in the eager stubs. */
const LAZY_MARKERS: Record<string, string> = {
  menus: 'menu-item-label',
  'vault picker': 'Opened just now',
  bookmarks: 'The cursor is not under a heading',
  backlinks: 'No backlinks found',
  'search pane': 'Try fewer words, a different operator',
  bases: 'Could not create the database',
  canvas: 'cv-viewport',
  diagrams: 'dg-rail',
  daily: 'There is no earlier daily note',
  'web viewer': 'Only http and https addresses can be opened',
  sync: 'Sync needs attention',
  plugins: 'plugins failed to start',
};

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
}

const hasMark = (page: Page, name: string) => page.evaluate((n) => performance.getEntriesByName(`tessera:${n}`).length > 0, name);

test('no lazy feature implementation loads before the layout is restored', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'loading order does not depend on the form factor');
  await boot(page);
  const first = await page.evaluate(() => window.__tessera!.workspace.leaves().length);
  expect(first).toBeGreaterThan(0);
  await page.evaluate(async () => (window.__tessera!.workspace as unknown as { flush(): Promise<void> }).flush());

  const bodies = new Map<string, string>();
  page.on('response', async (res) => {
    if (/\.js(\?|$)/.test(res.url())) bodies.set(res.url(), await res.text().catch(() => ''));
  });
  await page.reload();
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0);
  // Background features may start right after the restore mark, so the cut-off is the mark's own time.
  const earlyUrls: string[] = await page.evaluate(() => {
    const restored = performance.getEntriesByName('tessera:restored')[0].startTime;
    return performance.getEntriesByType('resource').filter((r) => /\.js(\?|$)/.test(r.name) && r.startTime <= restored).map((r) => r.name);
  });
  await page.waitForTimeout(100);
  const early = earlyUrls.map((url) => ({ url, text: bodies.get(url) ?? '' }));

  expect(early.length, 'chunks requested before restore').toBeGreaterThan(0);
  for (const [name, marker] of Object.entries(LAZY_MARKERS)) {
    const hit = early.find((l) => l.text.includes(marker));
    expect(hit?.url, `${name} implementation loaded before restore`).toBeUndefined();
  }
  expect(early.map((l) => l.url).filter((u) => /GraphView|CanvasView|isomorphic-git|mermaid|katex/i.test(u))).toEqual([]);
  info.annotations.push({ type: 'startup-chunks', description: early.map((l) => l.url.replace(ORIGIN, '')).join(', ') });
});

test('background features load after startup without a trigger', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'loading order does not depend on the form factor');
  await boot(page);
  // The backlinks status item needs an open note; a fresh vault starts on Home.
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.workspace.openFile(app.vault.markdownFiles()[0].path);
  });
  // The backlinks status item and the bookmark file menu come from features that load once idle.
  await page.waitForFunction(() => document.querySelector('.bl-status') !== null, null, { timeout: 15_000 });
  expect(await hasMark(page, 'restored')).toBe(true);
});

const NOTE = '# Lazy start\n\nLinks to [[Other note]] and mentions Other note in plain text.\n\n## Heading\n\ntext\n';

async function seedLazyFiles(page: Page): Promise<void> {
  await page.evaluate(async (note) => {
    const app = window.__tessera!;
    const make = async (p: string, t: string) => {
      if (!app.vault.exists(p)) await app.vault.create(p, t);
    };
    await make('Lazy start.md', note);
    await make('Other note.md', '# Other note\n\n[[Lazy start]]\n');
    await make('Lazy board.canvas', '{"nodes":[{"id":"n1","type":"text","text":"hello","x":0,"y":0,"width":200,"height":80}],"edges":[]}');
    await make('Lazy table.base', 'views:\n  - type: table\n    name: Table\n    order:\n      - file.name\n');
    await app.metadata.ready;
  }, NOTE);
}

const flush = (page: Page) =>
  page.evaluate(async () => {
    await (window.__tessera!.workspace as unknown as { flush(): Promise<void> }).flush();
    await window.__tessera!.settings.flush();
  });

const VIEWS: { name: string; selector: string; open: string; feature?: string }[] = [
  { name: 'base', selector: '.bs-root', open: `ws.openFile('Lazy table.base')` },
  { name: 'canvas', selector: '.cv-root', open: `ws.openFile('Lazy board.canvas')` },
  { name: 'graph', selector: '.gr-view', open: `ws.openView('graph', { target: 'tab' })` },
  { name: 'local graph', selector: '.gr-view.is-local', open: `ws.openView('localgraph', { target: 'tab', state: { center: 'Lazy start.md' } })` },
  { name: 'web viewer', selector: '.wf-web', open: `ws.openView('webview', { target: 'tab' })`, feature: 'web-viewer' },
];

for (const v of VIEWS) {
  test(`the ${v.name} view opens from a cold start and restores as the active tab`, async ({ app: page }, info) => {
    test.skip(info.project.name !== 'desktop' && v.name !== 'base', 'the desktop run covers every view; mobile covers one');
    await boot(page);
    await seedLazyFiles(page);
    if (v.feature) {
      await page.evaluate((id) => window.__tessera!.settings.set('features', id, true), v.feature);
      await flush(page);
      await page.reload();
      await page.waitForSelector('.ws-root', { timeout: 20_000 });
      await page.waitForFunction(() => !!window.__tessera);
    }
    await page.evaluate(`(async () => { const ws = window.__tessera.workspace; await ${v.open}; })()`);
    await expect(page.locator(`.ws-leaf-content ${v.selector}`).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.ws-view-error')).toHaveCount(0);
    await flush(page);

    // A fresh page load: the saved layout makes this view the active tab, so restore has to load its code.
    await page.reload();
    await page.waitForSelector('.ws-root', { timeout: 20_000 });
    await expect(page.locator(`.ws-leaf-content ${v.selector}`).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.ws-view-error')).toHaveCount(0);
  });
}

const LEFT_PANES = new Set(['search', 'bookmarks', 'tags']);
const PANES = ['search', 'bookmarks', 'backlinks', 'outgoing-links', 'tags', 'outline', 'file-properties', 'all-properties', 'footnotes', 'calendar'];

for (const pane of PANES) {
  test(`the ${pane} pane loads on first use and fills the sidebar`, async ({ app: page }, info) => {
    test.skip(info.project.name !== 'desktop', 'panes are covered by panes_mobile on phones');
    await boot(page);
    await seedLazyFiles(page);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Lazy start.md'));
    await page.evaluate((id) => window.__tessera!.workspace.revealPane(id), pane);
    // A pane in a collapsed sidebar stays unloaded, so only the sidebar that shows this pane counts.
    const body = page.locator(`.ws-sidebar.is-${LEFT_PANES.has(pane) ? 'left' : 'right'} .ws-sidebar-body`);
    await expect(body.locator('.lazy-placeholder')).toHaveCount(0, { timeout: 15_000 });
    await expect(body.locator(':scope > *').first()).toBeVisible();
    await expect(page.locator('.ws-view-error')).toHaveCount(0);
  });
}

test('a sidebar pane in the restored layout loads after first paint without moving the layout', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'sidebar placement is a desktop concern');
  await boot(page);
  await seedLazyFiles(page);
  await page.evaluate(() => {
    const ws = window.__tessera!.workspace;
    void ws.openFile('Lazy start.md');
    ws.revealPane('outline');
  });
  await flush(page);
  await page.addInitScript(() => {
    // Records the sidebar box while the placeholder is showing and again once the pane has rendered.
    const boxes: { placeholder?: DOMRect; loaded?: DOMRect } = {};
    (window as unknown as { __boxes: typeof boxes }).__boxes = boxes;
    new MutationObserver(() => {
      const side = document.querySelector('.ws-sidebar.is-right .ws-sidebar-inner');
      if (!side) return;
      const placeholder = side.querySelector('.lazy-placeholder');
      if (placeholder && !boxes.placeholder) boxes.placeholder = side.getBoundingClientRect();
      if (!placeholder && side.querySelector('.ws-sidebar-body > *') && boxes.placeholder && !boxes.loaded) boxes.loaded = side.getBoundingClientRect();
    }).observe(document, { subtree: true, childList: true });
  });
  await page.reload();
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await expect(page.locator('.ws-sidebar.is-right .ws-sidebar-body > *').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.ws-sidebar.is-right .lazy-placeholder')).toHaveCount(0, { timeout: 15_000 });
  const boxes = await page.evaluate(() => (window as unknown as { __boxes: { placeholder?: DOMRect; loaded?: DOMRect } }).__boxes);
  // The placeholder can be missed when the chunk is already cached; when seen, the box must not change.
  if (boxes.placeholder && boxes.loaded) {
    expect(boxes.loaded.width).toBe(boxes.placeholder.width);
    expect(boxes.loaded.height).toBe(boxes.placeholder.height);
  }
});

test('lazy commands are listed before they load and run on first use', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'command registry behavior is shared by both layouts');
  await boot(page);
  const names: string[] = await page.evaluate(() => window.__tessera!.commands.available().map((c) => c.name));
  for (const n of ['Databases: Create new database', 'Create new canvas', "Daily notes: Open today's daily note", 'Search: search in all files', 'Slides: Start presentation']) {
    expect(names, n).toContain(n);
  }
  await page.evaluate(() => window.__tessera!.commands.execute('bases:new'));
  await expect(page.locator('.ws-leaf-content .bs-root').first()).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => window.__tessera!.commands.execute('canvas:new'));
  await expect(page.locator('.ws-leaf-content .cv-root').first()).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => window.__tessera!.commands.execute('daily-notes:open-today'));
  await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile() ?? ''), { timeout: 15_000 }).toMatch(/\d{4}-\d{2}-\d{2}\.md$/);
  // A command with a hotkey stays reachable through the keymap.
  expect(await page.evaluate(() => window.__tessera!.commands.hotkeysFor('global-search:open').length)).toBe(1);
});

test('the settings tabs of lazy features open on first use', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'settings layout is covered by the shell specs');
  await boot(page);
  for (const tab of ['templates', 'daily-notes', 'file-recovery', 'plugins']) {
    await page.evaluate((id) => window.__tessera!.ui.openSettings(id), tab);
    await expect(page.locator('.modal-settings .settings-tab').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.modal-settings .ws-view-error')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-settings')).toHaveCount(0);
  }
});

test('disabling a lazy feature in settings removes its commands and views after a reopen', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'feature toggles are the same on both layouts');
  await boot(page);
  const has = (id: string) => page.evaluate((c) => !!window.__tessera!.commands.get(c), id);
  expect(await has('bases:new')).toBe(true);
  expect(await has('slides:start')).toBe(true);
  await page.evaluate(() => {
    window.__tessera!.settings.set('features', 'bases', false);
    window.__tessera!.settings.set('features', 'slides', false);
  });
  await flush(page);
  await page.evaluate(() => window.__tesseraReopen!());
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  expect(await has('bases:new')).toBe(false);
  expect(await has('slides:start')).toBe(false);
  expect(await has('canvas:new')).toBe(true);
});

test('the first frame needs no icon from the deferred icon chunk', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop', 'one form factor is enough');
  await boot(page);
  await seedLazyFiles(page);
  await page.evaluate(async () => {
    const app = window.__tessera!;
    await app.workspace.openFile('Lazy start.md');
    for (const p of ['search', 'bookmarks', 'tags', 'outline', 'backlinks', 'file-properties']) app.workspace.revealPane(p);
  });
  await flush(page);
  // Hold the deferred icons back so any icon the restored layout needs from them would show up empty.
  let held = 0;
  await page.route(/\/assets\/iconsMore-[^/]+\.js$/, async (route) => {
    held++;
    await new Promise((r) => setTimeout(r, 3000));
    await route.fallback();
  });
  await page.reload();
  await page.waitForFunction(() => performance.getEntriesByName('tessera:restored').length > 0, null, { timeout: 20_000 });
  await page.waitForTimeout(500);
  const empty = await page.evaluate(() => [...document.querySelectorAll('svg.icon')].filter((s) => s.innerHTML === '').map((s) => s.closest('[class]')?.className ?? '?'));
  expect(held).toBe(1);
  expect(empty).toEqual([]);
  // Once the chunk arrives, icons outside the startup set render too.
  await page.waitForFunction(() => document.querySelectorAll('svg.icon').length > 0 && [...document.querySelectorAll('svg.icon')].every((s) => s.innerHTML !== ''), null, { timeout: 10_000 });
});
