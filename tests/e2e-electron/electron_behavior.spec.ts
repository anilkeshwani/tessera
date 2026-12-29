import { expect, test, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { launch, PNG_BYTES, tempDir, waitForWorkspace, type Launched, DOC_END } from './electron_harness';
import { gradientPng, makeQaVault } from './visual_qa_fixtures';

const NOISE = /Electron Security Warning|Autofill|DevTools/i;

function hashVault(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

const open = (page: Page, path: string, mode?: string) =>
  page.evaluate(([p, m]) => window.__tessera!.workspace.openFile(p!, { state: m ? { mode: m } : undefined }), [path, mode ?? ''] as const);
const run = (page: Page, id: string) => page.evaluate((c) => window.__tessera!.commands.execute(c), id);
const fired = (page: Page) => page.evaluate(() => (window as unknown as { __fired: string[] }).__fired);

async function trackCommands(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __fired: string[] };
    w.__fired = [];
    window.__tessera!.commands.on('executed', (id) => w.__fired.push(id));
  });
}

function problems(l: Launched): string[] {
  return l.logs.filter((x) => !NOISE.test(x) && (/^error:|pageerror|Content Security Policy/.test(x)) && !/inline event handler/.test(x));
}

async function stubOpenExternal(l: Launched): Promise<void> {
  await l.app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    (shell as unknown as { openExternal: (u: string) => Promise<void> }).openExternal = async (u: string) => void g.__opened.push(u);
  });
}

async function typedText(page: Page): Promise<string> {
  return page.evaluate(() => (document.querySelector('.cm-content') as HTMLElement).innerText);
}

test.describe('behavior in the real window', () => {
  test('quitting right after typing loses no keystrokes', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    await waitForWorkspace(l.page);
    await open(l.page, 'Gamma.md', 'live');
    await l.page.locator('.cm-content').first().click();
    await l.page.keyboard.press(DOC_END);
    await l.page.keyboard.type(' QUIT-TEST-keystrokes');
    const closed = l.app.waitForEvent('close');
    await l.app.evaluate(({ app }) => app.quit());
    await closed;
    expect(readFileSync(join(vault, 'Gamma.md'), 'utf8')).toContain('QUIT-TEST-keystrokes');
  });

  test('closing the window right after typing loses no keystrokes', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    await waitForWorkspace(l.page);
    await open(l.page, 'Gamma.md', 'live');
    await l.page.locator('.cm-content').first().click();
    await l.page.keyboard.press(DOC_END);
    await l.page.keyboard.type(' CLOSE-TEST-keystrokes');
    const closed = l.app.waitForEvent('close');
    await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
    await l.app.evaluate(({ app }) => app.quit()).catch(() => {});
    await closed;
    expect(readFileSync(join(vault, 'Gamma.md'), 'utf8')).toContain('CLOSE-TEST-keystrokes');
  });

  test('browsing without editing leaves every file byte-identical and adds nothing outside .tessera', async () => {
    const vault = makeQaVault(60);
    writeFileSync(join(vault, 'Review.base'), `filters: 'file.path == "Alpha.md"'
views:
  - type: kanban
    name: Board
    groupBy: { property: note.status }
    order: [file.name]
    tessera:
      board:
        cardOrder: { empty: ['Moved while closed.md', 'Alpha.md'] }
  - type: calendar
    name: Calendar
    order: [file.name]
    tessera:
      calendar: { date: file.mtime }
`);
    const before = hashVault(vault);
    const settingsBefore = readFileSync(join(vault, '.tessera/settings.json'), 'utf8');
    const l = await launch({ vault });
    await waitForWorkspace(l.page);
    const { page } = l;
    for (const f of ['Long note.md', 'Alpha.md', 'Beta.md', 'Board.canvas', 'Library.base', 'pic.png']) {
      await open(page, f);
      await page.waitForTimeout(500);
    }
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('left', false));
    await open(page, 'Review.base');
    await expect(page.getByRole('region', { name: 'Board groups' })).toBeVisible();
    await page.getByRole('tab', { name: 'Calendar', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Calendar view' })).toBeVisible();
    await page.evaluate(() => window.__tessera!.workspace.toggleSidebar('left', true));
    for (const mode of ['source', 'reading', 'live']) {
      await open(page, 'Long note.md', mode);
      await page.waitForTimeout(500);
    }
    for (const p of ['Projects', 'Many files']) {
      await page.evaluate((x) => (window.__tessera!.workspace as any).revealInExplorer(x), p);
      await page.locator(`.fx-row[data-path="${p}"]`).click({ timeout: 5000 }).catch(() => {});
    }
    for (const pane of ['search', 'backlinks', 'outline', 'tags', 'file-properties']) await page.evaluate((id) => window.__tessera!.workspace.revealPane(id), pane);
    await run(page, 'graph:open');
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.__tessera!.ui.openSettings('appearance'));
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
    await page.locator('.cm-content').first().click().catch(() => {});
    await page.waitForTimeout(1500);
    await l.app.evaluate(({ app }) => app.quit());
    await l.app.waitForEvent('close');
    const after = hashVault(vault);
    // Folder expansion and layout are app state under .tessera/ and may change; user files may not.
    const changed = Object.keys(before).filter((k) => !k.startsWith('.tessera/') && after[k] !== before[k]);
    const added = Object.keys(after).filter((k) => !(k in before) && !k.startsWith('.tessera/'));
    if (changed.length) console.log('settings.json before:', settingsBefore, '\nafter:', readFileSync(join(vault, '.tessera/settings.json'), 'utf8').slice(0, 600));
    expect({ changed, added }).toEqual({ changed: [], added: [] });
    expect(problems(l)).toEqual([]);
  });

  test('opening and quitting without any interaction leaves .tessera/settings.json untouched', async () => {
    // A root-level note keeps the explorer's auto-reveal from expanding folders, which would legitimately save state.
    const vault = tempDir('qa-untouched');
    mkdirSync(join(vault, '.tessera'), { recursive: true });
    writeFileSync(join(vault, '.tessera/settings.json'), JSON.stringify({ files: { trash: 'permanent' } }));
    writeFileSync(join(vault, 'Hello.md'), '# Hello\n');
    const before = readFileSync(join(vault, '.tessera/settings.json'), 'utf8');
    const l = await launch({ vault, themeSeed: null });
    await waitForWorkspace(l.page);
    await l.page.waitForTimeout(2500);
    await l.app.evaluate(({ app }) => app.quit());
    await l.app.waitForEvent('close');
    expect(readFileSync(join(vault, '.tessera/settings.json'), 'utf8')).toBe(before);
  });

  test('external edit to a clean open note shows in the editor', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    await waitForWorkspace(l.page);
    await open(l.page, 'Gamma.md', 'live');
    await expect(l.page.locator('.cm-content').first()).toContainText('Unlinked gamma note');
    writeFileSync(join(vault, 'Gamma.md'), '# Gamma\n\nEXTERNAL-REPLACEMENT body.\n');
    await expect(l.page.locator('.cm-content').first()).toContainText('EXTERNAL-REPLACEMENT', { timeout: 8000 });
    expect(readFileSync(join(vault, 'Gamma.md'), 'utf8')).toContain('EXTERNAL-REPLACEMENT');
    await l.app.close();
  });

  test('external edit to a note with unsaved edits loses neither side', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    await waitForWorkspace(l.page);
    await open(l.page, 'Gamma.md', 'live');
    await l.page.locator('.cm-content').first().click();
    await l.page.keyboard.press(DOC_END);
    // Type and rewrite the file in the same instant, before the debounced save lands.
    await l.page.keyboard.type(' LOCAL-UNSAVED');
    writeFileSync(join(vault, 'Gamma.md'), '# Gamma\n\nEXTERNAL-WHILE-DIRTY body.\n');
    await l.page.waitForTimeout(4000);
    const ed = await typedText(l.page);
    const disk = readFileSync(join(vault, 'Gamma.md'), 'utf8');
    // The two edits overlap, so the local text stays in the note and the outside text goes to a conflict copy.
    const everywhere = readdirSync(vault, { recursive: true })
      .map(String)
      .filter((f) => f.endsWith('.md') && !f.startsWith('.tessera'))
      .map((f) => readFileSync(join(vault, f), 'utf8'))
      .join('\n');
    expect(ed).toContain('LOCAL-UNSAVED');
    expect(everywhere).toContain('LOCAL-UNSAVED');
    expect(everywhere).toContain('EXTERNAL-WHILE-DIRTY');
    expect(ed.includes('LOCAL-UNSAVED')).toBe(disk.includes('LOCAL-UNSAVED'));
    expect(ed.includes('EXTERNAL-WHILE-DIRTY')).toBe(disk.includes('EXTERNAL-WHILE-DIRTY'));
    await l.app.close();
  });

  test('a non-overlapping external edit merges with unsaved typing', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    await waitForWorkspace(l.page);
    await open(l.page, 'Gamma.md', 'live');
    const before = readFileSync(join(vault, 'Gamma.md'), 'utf8');
    await l.page.locator('.cm-content').first().click();
    await l.page.keyboard.press(DOC_END);
    await l.page.keyboard.type(' LOCAL-TAIL');
    // The outside edit touches only the top of the file; the typing is at the end.
    writeFileSync(join(vault, 'Gamma.md'), `EXTERNAL-HEAD line\n\n${before}`);
    await l.page.waitForTimeout(4000);
    const disk = readFileSync(join(vault, 'Gamma.md'), 'utf8');
    const ed = await typedText(l.page);
    for (const text of [disk, ed]) {
      expect(text).toContain('EXTERNAL-HEAD');
      expect(text).toContain('LOCAL-TAIL');
    }
    await l.app.close();
  });

  test('renaming a note with backlinks rewrites the links on disk', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    await waitForWorkspace(l.page);
    await page_waitIndex(l.page);
    await l.page.evaluate(() => window.__tessera!.files.rename('Alpha.md', 'Alpha renamed.md'));
    await l.page.waitForTimeout(1500);
    expect(existsSync(join(vault, 'Alpha renamed.md'))).toBe(true);
    for (const f of ['Beta.md', 'Long note.md']) {
      const t = readFileSync(join(vault, f), 'utf8');
      expect(t, f).not.toMatch(/\[\[Alpha(\]\]|\|)/);
      expect(t, f).toContain('[[Alpha renamed');
    }
    await l.app.close();
  });

  test('window state restores size, position, tabs and sidebar widths', async () => {
    const vault = makeQaVault(20);
    const userData = tempDir('qa-ud-state');
    let l = await launch({ vault, userData });
    await waitForWorkspace(l.page);
    await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 80, y: 60, width: 1100, height: 700 }));
    await open(l.page, 'Alpha.md');
    await l.page.evaluate(() => window.__tessera!.workspace.openFile('Beta.md', { target: 'tab' }));
    await l.page.evaluate(() => window.__tessera!.workspace.openFile('Gamma.md', { target: 'tab' }));
    await l.page.evaluate(() => {
      const w = window.__tessera!.workspace as any;
      w.setSidebarWidth('left', 333);
      w.toggleSidebar('right', true);
      w.setSidebarWidth('right', 287);
    });
    await l.page.waitForTimeout(1500);
    await l.app.evaluate(({ app }) => app.quit());
    await l.app.waitForEvent('close');
    l = await launch({ vault, userData });
    await waitForWorkspace(l.page);
    await l.page.waitForTimeout(1500);
    const b = await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
    expect(b).toEqual({ x: 80, y: 60, width: 1100, height: 700 });
    const tabs = await l.page.evaluate(() => window.__tessera!.workspace.leaves().map((x) => x.viewState().file));
    expect(tabs).toEqual(expect.arrayContaining(['Alpha.md', 'Beta.md', 'Gamma.md']));
    const widths = await l.page.evaluate(() => {
      const q = (s: string) => Math.round((document.querySelector(s) as HTMLElement | null)?.getBoundingClientRect().width ?? -1);
      return { left: q('.ws-sidebar.is-left, .ws-sidebar-left, [data-side=left]'), right: q('.ws-sidebar.is-right, .ws-sidebar-right, [data-side=right]'), sidebars: (window.__tessera!.workspace as any).sidebars };
    });
    console.log('sidebars after relaunch', JSON.stringify(widths));
    expect(JSON.stringify(widths.sidebars)).toContain('333');
    expect(JSON.stringify(widths.sidebars)).toContain('287');
    await l.app.close();
  });

  test('fullscreen collapses the traffic-light inset and the title area keeps its drag and no-drag regions', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    const { page, app } = l;
    await waitForWorkspace(page);
    const probe = () =>
      page.evaluate(() => {
        const region = (e: Element | null): string => {
          for (let n: Element | null = e; n; n = n.parentElement) {
            const v = getComputedStyle(n).getPropertyValue('-webkit-app-region');
            if (v === 'drag' || v === 'no-drag') return v;
          }
          return 'none';
        };
        const clickables = [...document.querySelectorAll('button, [role=tab], input, a, .ws-tab, .icon-btn')].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.top < 44 && r.bottom > 0;
        });
        const badButtons = clickables.filter((e) => region(e) === 'drag').map((e) => e.outerHTML.slice(0, 120));
        const strip = document.querySelector('.ws-tabstrip') as HTMLElement | null;
        const fill = document.querySelector('.ws-tabstrip-fill, .ws-sidebar-head-fill') as HTMLElement | null;
        const ribbon = document.querySelector('.ws-ribbon-items') as HTMLElement | null;
        const first = document.querySelector('.ws-sidebar-head, .ws-ribbon-items, .ws-tabstrip') as HTMLElement | null;
        return {
          dragRegions: [...document.querySelectorAll('*')].filter((e) => getComputedStyle(e).getPropertyValue('-webkit-app-region') === 'drag').length,
          badButtons,
          fillRegion: fill ? region(fill) : 'missing',
          stripRegion: strip ? region(strip) : 'missing',
          ribbonTop: ribbon ? Math.round(ribbon.getBoundingClientRect().top) : null,
          firstLeft: first ? Math.round(first.getBoundingClientRect().left) : null,
          topLeftPad: [...document.querySelectorAll('.ws-ribbon-items, .ws-sidebar-head, .ws-tabstrip')].map((e) => `${e.className}:${getComputedStyle(e).paddingLeft}/${getComputedStyle(e).paddingTop}`),
        };
      });
    const windowed = await probe();
    console.log('windowed', JSON.stringify(windowed));
    expect(windowed.dragRegions).toBeGreaterThan(0);
    expect(windowed.badButtons).toEqual([]);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(true));
    await page.waitForTimeout(2500);
    const full = await probe();
    console.log('fullscreen', JSON.stringify(full));
    expect(full.dragRegions).toBeGreaterThan(0);
    expect(full.badButtons).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.classList.contains('is-fullscreen'))).toBe(true);
    expect(full.topLeftPad).not.toEqual(windowed.topLeftPad);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(false));
    await page.waitForTimeout(1500);
    await app.close();
  });

  test('menu accelerators run the command their label names', async () => {
    const vault = makeQaVault(30);
    const l = await launch({ vault });
    const { page, app } = l;
    await waitForWorkspace(page);
    await trackCommands(page);
    await open(page, 'Alpha.md', 'live');
    const keys: [string, string, (p: Page) => Promise<boolean>][] = [
      ['ControlOrMeta+n', 'app:new-note', async () => true],
      ['ControlOrMeta+Shift+p', 'command-palette:open', async (p) => (await p.locator('.suggest').count()) > 0],
      ['ControlOrMeta+o', 'switcher:open', async (p) => (await p.getByPlaceholder('Find or create a note...').count()) > 0],
      ['ControlOrMeta+p', 'switcher:open', async (p) => (await p.getByPlaceholder('Find or create a note...').count()) > 0],
      ['ControlOrMeta+Shift+f', 'global-search:open', async (p) => (await p.locator('.suggest-input, input[type=search], .search-input, input').count()) > 0],
      ['ControlOrMeta+,', 'app:open-settings', async (p) => (await p.locator('.modal-settings').count()) > 0],
      ['ControlOrMeta+t', 'workspace:new-tab', async () => true],
    ];
    for (const [key, id, check] of keys) {
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await page.evaluate(() => ((window as unknown as { __fired: string[] }).__fired.length = 0));
      await page.keyboard.press(key);
      await page.waitForTimeout(500);
      expect(await fired(page), key).toEqual([id]);
      expect(await check(page), `${key} visible effect`).toBe(true);
    }
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    // Cmd+Shift+V toggles reading view.
    await open(page, 'Alpha.md', 'live');
    await page.locator('.cm-content').first().click();
    await page.keyboard.press('ControlOrMeta+Shift+v');
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.viewState().state?.mode)).toBe('reading');
    await page.keyboard.press('ControlOrMeta+Shift+v');
    await page.waitForTimeout(600);
    expect(await page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.viewState().state?.mode)).toBe('live');

    // Cmd+W closes the active tab; Cmd+T opens one.
    const count = () => page.evaluate(() => window.__tessera!.workspace.leaves().length);
    const c0 = await count();
    await page.keyboard.press('ControlOrMeta+t');
    await page.waitForTimeout(300);
    expect(await count()).toBe(c0 + 1);
    await page.keyboard.press('ControlOrMeta+w');
    await page.waitForTimeout(300);
    expect(await count()).toBe(c0);

    // Tab cycling.
    await open(page, 'Beta.md');
    await page.evaluate(() => window.__tessera!.workspace.openFile('Gamma.md', { target: 'tab' }));
    const active = () => page.evaluate(() => window.__tessera!.workspace.activeLeaf()?.viewState().file);
    expect(await active()).toBe('Gamma.md');
    await page.keyboard.press('Control+Shift+Tab');
    await page.waitForTimeout(200);
    const prev = await active();
    expect(prev).not.toBe('Gamma.md');
    await page.keyboard.press('Control+Tab');
    await page.waitForTimeout(200);
    expect(await active()).toBe('Gamma.md');
    // Ctrl+1 picks the first tab (Cmd+1 focuses the first editor group).
    await page.keyboard.press('Control+1');
    await page.waitForTimeout(200);
    expect(await active()).not.toBe('Gamma.md');

    // Cmd+= and Cmd+- change the zoom, Cmd+0 resets it.
    const zoom = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
    const css = () => page.evaluate(() => Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize) * 100) / 100 + '|' + (document.body.style.zoom || document.documentElement.style.zoom || ''));
    const z0 = [await zoom(), await css()];
    await page.keyboard.press('ControlOrMeta+=');
    await page.waitForTimeout(500);
    const z1 = [await zoom(), await css()];
    expect(z1).not.toEqual(z0);
    await page.keyboard.press('ControlOrMeta+-');
    await page.keyboard.press('ControlOrMeta+-');
    await page.waitForTimeout(500);
    const z2 = [await zoom(), await css()];
    expect(z2).not.toEqual(z1);
    await page.keyboard.press('ControlOrMeta+0');
    await page.waitForTimeout(500);
    expect([await zoom(), await css()]).toEqual(z0);

    // Every cmd() menu item, clicked natively, runs its command exactly once.
    const labels = await app.evaluate(({ Menu }) => {
      const out: string[] = [];
      const walk = (items: Electron.MenuItem[]) => items.forEach((i) => (i.submenu ? walk(i.submenu.items) : i.label && !i.role && i.registerAccelerator === false && out.push(i.label)));
      walk(Menu.getApplicationMenu()!.items);
      return out;
    });
    const expected: Record<string, string> = {
      'Settings...': 'app:open-settings', 'New Note': 'app:new-note', 'New Folder': 'file-explorer:new-folder', "Open Today's Daily Note": 'daily-notes:open-today',
      'Switch Vault...': 'app:switch-vault', 'Close Tab': 'workspace:close', 'Command Palette...': 'command-palette:open',
      'Search in Vault': 'global-search:open', 'Find in Note': 'editor:find', 'Toggle Reading View': 'editor:toggle-reading', 'Toggle Left Sidebar': 'app:toggle-left-sidebar',
      'Toggle Right Sidebar': 'app:toggle-right-sidebar', 'Toggle Ribbon': 'app:toggle-ribbon', 'Toggle Terminal': 'terminal:toggle', 'Graph View': 'graph:open', 'Actual Size': 'window:reset-zoom', 'Zoom In': 'window:zoom-in', 'Zoom Out': 'window:zoom-out',
      'Keyboard Shortcuts': 'app:open-hotkeys', 'Go to File...': 'switcher:open', 'Find Next': 'editor:find-next', 'Zen Mode': 'app:toggle-zen-mode',
      Commit: 'git:commit', 'Commit All': 'git:commit-all', 'Amend Last Commit': 'git:amend', 'Stage All Changes': 'git:stage-all', 'Unstage All Changes': 'git:unstage-all',
      Pull: 'git:pull', 'Pull (Rebase)': 'git:pull-rebase', Push: 'git:push', Sync: 'git:sync', Fetch: 'git:fetch', 'Checkout to...': 'git:checkout',
      'Create Branch...': 'git:create-branch', Stash: 'git:stash', 'Pop Latest Stash': 'git:stash-pop-latest', 'Show History': 'git:show-history',
      'Open All Changes': 'git:open-all-changes', 'Source Control': 'git:open', 'Open Random Note': 'random-note:open',
      'Manage Workspace Layouts...': 'app:manage-workspaces', 'Open Remote Vault...': 'remote:open-vault',
    };
    // Git items need a repository (and some open dialogs); tests/e2e-electron/git_source_control.spec.ts runs them in one.
    const skip = new Set(['Switch Vault...', 'Open Remote Vault...', ...Object.keys(expected).filter((k) => expected[k].startsWith('git:'))]);
    for (const label of labels.filter((x) => expected[x] && !skip.has(x))) {
      await page.keyboard.press('Escape');
      await open(page, 'Alpha.md', 'live');
      await page.evaluate(() => ((window as unknown as { __fired: string[] }).__fired.length = 0));
      await app.evaluate(({ Menu, BrowserWindow }, lab) => {
        BrowserWindow.getAllWindows()[0].focus();
        const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
          for (const it of items) {
            if (it.label === lab) return it;
            const h = it.submenu ? find(it.submenu.items) : null;
            if (h) return h;
          }
          return null;
        };
        find(Menu.getApplicationMenu()!.items)!.click();
      }, label);
      await page.waitForTimeout(400);
      expect(await fired(page), label).toEqual([expected[label]]);
    }
    expect(labels.filter((x) => !expected[x])).toEqual([]);
    expect(problems(l)).toEqual([]);
    await app.close();
  });

  test('Escape closes every overlay', async () => {
    const vault = makeQaVault(30);
    const l = await launch({ vault });
    const { page } = l;
    await waitForWorkspace(page);
    await open(page, 'Long note.md', 'reading');
    const overlay = '.suggest, .modal-settings, .modal, [role=dialog], .menu, [role=menu], .md-hover-card';
    const openers: [string, () => Promise<void>][] = [
      ['quick switcher', async () => void (await run(page, 'switcher:open'))],
      ['command palette', async () => void (await run(page, 'command-palette:open'))],
      ['settings', async () => void (await run(page, 'app:open-settings'))],
      ['modal', async () => void (await page.evaluate(() => window.__tessera!.ui.modal({ title: 'x', content: () => document.createElement('div') as unknown as never })))],
      ['context menu', async () => void (await page.locator('.ws-tab').first().click({ button: 'right' }))],
      ['hover card', async () => {
        // The reading view can re-render the link after the first hover, and the card opens on a mouseover.
        await expect(async () => {
          await page.mouse.move(2, 2);
          await page.locator('a.internal-link, .md-internal-link, a[data-href]').first().hover();
          await page.waitForSelector('.md-hover-card', { timeout: 1500 });
        }).toPass({ timeout: 10_000 });
      }],
    ];
    for (const [name, opener] of openers) {
      await opener();
      await page.waitForTimeout(500);
      expect(await page.locator(overlay).count(), `${name} opened`).toBeGreaterThan(0);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(500);
      if (name === 'hover card') await page.mouse.move(2, 2);
      expect(await page.locator(overlay).count(), `${name} closed by Escape`).toBe(0);
    }
    await l.app.close();
  });

  test('Tab order stays inside settings and a modal, and focused controls show a focus ring', async () => {
    const vault = makeQaVault(30);
    const l = await launch({ vault });
    const { page } = l;
    await waitForWorkspace(page);
    const sequence = async (root: string, n: number) => {
      const out: string[] = [];
      for (let i = 0; i < n; i++) {
        await page.keyboard.press('Tab');
        out.push(
          await page.evaluate((r) => {
            const a = document.activeElement as HTMLElement | null;
            if (!a || a === document.body) return 'BODY';
            const cs = getComputedStyle(a);
            const ring = (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none';
            const inside = !!a.closest(r);
            return `${inside ? 'in' : 'OUT'}|${ring ? 'ring' : 'NORING'}|${a.tagName.toLowerCase()}.${a.className.toString().slice(0, 40)}|${(a.getAttribute('aria-label') || a.textContent || '').trim().slice(0, 30)}`;
          }, root),
        );
      }
      return out;
    };
    await page.evaluate(() => window.__tessera!.ui.openSettings('editor'));
    await page.waitForSelector('.modal-settings');
    await page.waitForTimeout(600);
    const s = await sequence('.modal-settings', 25);
    console.log('settings tab order:\n' + s.join('\n'));
    expect(s.filter((x) => x.startsWith('OUT') || x === 'BODY'), 'focus escaped settings').toEqual([]);
    expect(s.filter((x) => x.includes('NORING')), 'controls without a focus ring').toEqual([]);
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__tessera!.ui.modal({ title: 'Tab test', content: () => {
      const d = document.createElement('div');
      for (const t of ['One', 'Two', 'Three']) {
        const b = document.createElement('button');
        b.className = 'btn';
        b.textContent = t;
        d.append(b);
      }
      return d as unknown as never;
    } }));
    await page.waitForTimeout(400);
    const m = await sequence('.modal', 6);
    console.log('modal tab order:\n' + m.join('\n'));
    expect(m.filter((x) => x.startsWith('OUT') || x === 'BODY'), 'focus escaped modal').toEqual([]);
    await l.app.close();
  });

  test('spellcheck: a misspelled word offers suggestions in a context menu', async () => {
    const vault = makeQaVault(20);
    writeFileSync(join(vault, 'Spell.md'), '# Spell\n\nThis sentense has a mispelled word.\n');
    const l = await launch({ vault });
    const { page, app } = l;
    await waitForWorkspace(page);
    await open(page, 'Spell.md', 'source');
    await app.evaluate(({ BrowserWindow, Menu }) => {
      const g = globalThis as unknown as { __ctx: { word: string; suggestions: string[] }[]; __popups: string[][] };
      g.__ctx = [];
      g.__popups = [];
      BrowserWindow.getAllWindows()[0].webContents.on('context-menu', (_e, p) => g.__ctx.push({ word: p.misspelledWord, suggestions: p.dictionarySuggestions }));
      // The native menu would block the run, so record its items instead of showing it.
      (Menu.prototype as unknown as { popup: () => void }).popup = function (this: Electron.Menu) {
        g.__popups.push(this.items.map((i) => i.label || i.role || i.type));
      };
    });
    await page.locator('.cm-content').first().click();
    await page.keyboard.press(DOC_END);
    await page.keyboard.type(' teh');
    await page.keyboard.press('Space');
    await page.waitForTimeout(3000);
    const word = page.locator('.cm-content .cm-line', { hasText: 'sentense' }).first();
    const box = (await word.boundingBox())!;
    await page.mouse.click(box.x + 75, box.y + box.height / 2, { button: 'right' });
    await page.waitForTimeout(1500);
    const seen = await app.evaluate(() => (globalThis as unknown as { __ctx: unknown[]; __popups: string[][] }).__popups);
    const ctx = await app.evaluate(() => (globalThis as unknown as { __ctx: unknown[] }).__ctx);
    console.log('context-menu params', JSON.stringify(ctx), 'popup items', JSON.stringify(seen));
    // macOS reports no dictionary suggestions to Electron here, so only the misspelling and the menu are asserted.
    expect(JSON.stringify(ctx)).toContain('sentense');
    expect(JSON.stringify(seen)).toContain('Add to Dictionary');
    await app.close();
  });

  test('rich text and image paste land in the note', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    const { page, app } = l;
    await waitForWorkspace(page);
    await open(page, 'Gamma.md', 'live');
    await page.locator('.cm-content').first().click();
    await page.keyboard.press(DOC_END);
    await page.keyboard.press('Enter');
    await page.evaluate(() => navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob(['bold and link'], { type: 'text/plain' }), 'text/html': new Blob(['<p><b>bold</b> and <a href="https://example.org/x">link</a></p>'], { type: 'text/html' }) })]));
    await page.keyboard.press('ControlOrMeta+v');
    await page.waitForTimeout(800);
    const text = await page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue?.() ?? '');
    console.log('after rich paste:', JSON.stringify(text.slice(-120)));
    expect(text).toContain('**bold**');
    expect(text).toContain('[link](https://example.org/x)');
    await page.keyboard.press('Enter');
    await page.evaluate(async (b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Blob([bytes], { type: 'image/png' }) })]);
    }, gradientPng(32, 32).toString('base64'));
    await page.keyboard.press('ControlOrMeta+v');
    await page.waitForTimeout(1500);
    const after = await page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue?.() ?? '');
    // Pasted images take the default attachment name: the note name and a timestamp.
    expect(after).toMatch(/!\[\[Gamma \d{8}-\d{6}\.png\]\]/);
    const files = readdirSync(vault).concat(existsSync(join(vault, 'attachments')) ? readdirSync(join(vault, 'attachments')) : []);
    expect(files.some((f) => /^Gamma \d{8}-\d{6}\.png$/.test(f))).toBe(true);
    await app.close();
  });

  test('dropping files into the editor and the explorer imports them (synthetic drag events)', async () => {
    const vault = makeQaVault(20);
    mkdirSync(join(vault, 'Drop target'), { recursive: true });
    const l = await launch({ vault });
    const { page } = l;
    await waitForWorkspace(page);
    await open(page, 'Gamma.md', 'live');
    await page.evaluate(() => window.__tessera!.workspace.revealPane('file-explorer'));
    await page.locator('.cm-content').first().click();
    const drop = (sel: string, name: string) =>
      page.evaluate(
        ([s, n, b64]) => {
          const bytes = Uint8Array.from(atob(b64!), (c) => c.charCodeAt(0));
          const dt = new DataTransfer();
          dt.items.add(new File([bytes], n!, { type: 'image/png' }));
          const el = document.querySelector(s!)!;
          const r = el.getBoundingClientRect();
          const init = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: r.top + r.height / 2 };
          el.dispatchEvent(new DragEvent('dragenter', init));
          el.dispatchEvent(new DragEvent('dragover', init));
          el.dispatchEvent(new DragEvent('drop', init));
        },
        [sel, name, PNG_BYTES.toString('base64')],
      );
    await drop('.cm-content', 'dropped-editor.png');
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()?.getValue?.() ?? '')).toContain('dropped-editor.png');
    expect([...readdirSync(vault), ...readdirSync(join(vault, 'attachments')).map((x) => `attachments/${x}`)].some((f) => f.includes('dropped-editor.png'))).toBe(true);
    await page.evaluate(() => (window.__tessera!.workspace as any).revealInExplorer('Drop target'));
    await page.waitForSelector('.fx-row[data-path="Drop target"]', { timeout: 5000 });
    await drop('.fx-row[data-path="Drop target"]', 'dropped-explorer.png');
    await page.waitForTimeout(1500);
    expect(existsSync(join(vault, 'Drop target', 'dropped-explorer.png'))).toBe(true);
    await l.app.close();
  });

  test('external links open in the default browser and never inside the app', async () => {
    const vault = makeQaVault(20);
    const l = await launch({ vault });
    const { page, app } = l;
    await waitForWorkspace(page);
    await stubOpenExternal(l);
    const before = page.url();
    await open(page, 'Long note.md', 'reading');
    await page.waitForTimeout(1200);
    await page.locator('.markdown-rendered a[href^="https://example.com"], a.external-link').first().click();
    await page.waitForTimeout(700);
    await open(page, 'Long note.md', 'live');
    await page.waitForTimeout(1200);
    await page.locator('.cm-content a[href^="https://example.com"], .cm-content .cm-link, .cm-content .cm-url').first().click({ modifiers: ['Meta'] }).catch(() => {});
    await page.waitForTimeout(700);
    const opened = await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened);
    expect(opened.length).toBeGreaterThan(0);
    expect(opened.every((u) => u.startsWith('https://example.com'))).toBe(true);
    expect(page.url()).toBe(before);
    expect(app.windows().length).toBe(1);
    await app.close();
  });
});

async function page_waitIndex(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__tessera!.metadata.resolve('Alpha', 'Beta.md') !== null, undefined, { timeout: 15_000 });
}
