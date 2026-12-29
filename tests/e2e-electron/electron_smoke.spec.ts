import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, buildApp, launch, makeSmokeVault, seedVaultTheme, shoot, tempDir, waitForWorkspace, type Launched } from './electron_harness';

/** The key that moves the cursor to the end of a note. */
const DOC_END = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

test.describe.configure({ mode: 'serial' });

let vault: string;
let ctx: Launched;

const openFile = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);

async function eventually<T>(fn: () => T | Promise<T>, ok: (v: T) => boolean, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 100));
    v = await fn();
  }
  return v;
}

test.beforeAll(async () => {
  buildApp();
  vault = makeSmokeVault();
  ctx = await launch({ vault });
  await waitForWorkspace(ctx.page);
  await ctx.page.evaluate(() => {
    const w = window as unknown as { __viol: string[] };
    w.__viol = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__viol.push(`${e.violatedDirective} ${e.blockedURI} ${e.sample} ${e.sourceFile}:${e.lineNumber} ${(e.target as Element)?.outerHTML?.slice(0, 200) ?? e.target}`));
    new MutationObserver((ms) => {
      for (const m of ms) {
        const els = m.type === 'attributes' ? [m.target as Element] : [...m.addedNodes].filter((n): n is Element => n.nodeType === 1).flatMap((n) => [n as Element, ...(n as Element).querySelectorAll('*')]);
        for (const e of els) if ([...e.attributes].some((a) => /^on/.test(a.name))) w.__viol.push(`ONATTR ${e.outerHTML.slice(0, 200)}`);
      }
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
});

test.afterAll(async () => {
  await ctx?.app.close();
});

test('window shows the workspace and the file explorer lists files', async () => {
  const { page, app } = ctx;
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await expect(page.locator('.fx-row[data-path="Smoke note.md"]')).toBeVisible();
  expect(await page.locator('.fx-row').count()).toBeGreaterThan(5);
  await shoot(page, app, '01-workspace-light');
});

test('opening a note renders it and typing saves to disk', async () => {
  const { page } = ctx;
  await openFile(page, 'Smoke note.md');
  const content = page.locator('.cm-content').first();
  await expect(content).toContainText('Original body.');
  await content.click();
  await page.keyboard.press(DOC_END);
  await page.keyboard.type('Typed from the test.');
  const onDisk = await eventually(() => readFileSync(join(vault, 'Smoke note.md'), 'utf8'), (t) => t.includes('Typed from the test.'));
  expect(onDisk).toContain('Typed from the test.');
  expect(onDisk).toContain('Original body.');
});

test('an external change on disk shows in the open note', async () => {
  const { page } = ctx;
  await openFile(page, 'Smoke note.md');
  await page.waitForTimeout(800);
  writeFileSync(join(vault, 'Smoke note.md'), '# Smoke note\n\nChanged outside the app.\n');
  await expect(page.locator('.cm-content').first()).toContainText('Changed outside the app.', { timeout: 10_000 });
  // A brand new file shows up in the explorer.
  writeFileSync(join(vault, 'Made outside.md'), '# Outside\n');
  await expect(page.locator('.fx-row[data-path="Made outside.md"]')).toBeVisible({ timeout: 10_000 });
});

test('renaming through the app moves the file on disk', async () => {
  const { page } = ctx;
  await page.evaluate(() => window.__tessera!.files.rename('Smoke note.md', 'Renamed note.md'));
  expect(existsSync(join(vault, 'Renamed note.md'))).toBe(true);
  expect(existsSync(join(vault, 'Smoke note.md'))).toBe(false);
  await expect(page.locator('.fx-row[data-path="Renamed note.md"]')).toBeVisible();
});

test('deleting with the permanent setting removes the file without the system Trash', async () => {
  const { page } = ctx;
  expect(await page.evaluate(() => window.__tessera!.settings.store.files.trash)).toBe('permanent');
  const ok = await page.evaluate(() => window.__tessera!.files.delete('Doomed note.md'));
  expect(ok).toBe(true);
  expect(existsSync(join(vault, 'Doomed note.md'))).toBe(false);
});

test('system trash goes through shell.trashItem (stubbed so the real Trash stays untouched)', async () => {
  const { page, app } = ctx;
  const fakeTrash = tempDir('fake-trash');
  writeFileSync(join(vault, 'Trash me.md'), 'bye');
  await app.evaluate(({ shell }, dir) => {
    const fs = process.mainModule!.require('node:fs') as typeof import('node:fs');
    (shell as unknown as { trashItem: (p: string) => Promise<void> }).trashItem = async (p: string) => {
      fs.renameSync(p, `${dir}/${p.split('/').pop()}`);
    };
  }, fakeTrash);
  await page.evaluate(() => window.__tessera!.fs.systemTrash!('Trash me.md'));
  expect(existsSync(join(vault, 'Trash me.md'))).toBe(false);
  expect(existsSync(join(fakeTrash, 'Trash me.md'))).toBe(true);
});

test('the content security policy lets the full renderer work', async () => {
  const { page, app, logs } = ctx;
  logs.length = 0;
  await openFile(page, 'CSP note.md');
  await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
  await page.waitForSelector('.katex', { state: 'attached', timeout: 15_000 });
  await page.waitForTimeout(3000);
  // The PDF embed draws its page with PDF.js once it scrolls into view.
  await page.locator('.md-embed-pdf').last().scrollIntoViewIfNeeded();
  await page.waitForSelector('.pdf-embed-frame canvas, .pdf-embed-error', { state: 'attached', timeout: 15_000 });
  const probe = await page.evaluate(async () => {
    const q = (s: string) => document.querySelector(s);
    const imgs = [...document.querySelectorAll('img')].filter((i) => /pic\.png/.test(i.src));
    const audio = document.querySelector('audio') as HTMLAudioElement | null;
    const video = document.querySelector('video') as HTMLVideoElement | null;
    const id = (await window.tesseraNative!.vaults.list())[0].id;
    const range = await fetch(`vault://${id}/tone.wav`, { headers: { Range: 'bytes=0-9' } });
    const blobUrl = URL.createObjectURL(new Blob(['x']));
    const blobOk = (await (await fetch(blobUrl)).text()) === 'x';
    let evalBlocked = false;
    try {
      new Function('return 1')();
    } catch {
      evalBlocked = true;
    }
    (window as unknown as { __viol: string[] }).__viol = (window as unknown as { __viol: string[] }).__viol.filter((v) => !v.startsWith('script-src eval'));
    const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)'], { type: 'text/javascript' })));
    const workerOk = await new Promise<boolean>((res) => {
      w.onmessage = () => res(true);
      w.onerror = () => res(false);
      setTimeout(() => res(false), 3000);
    });
    return {
      katex: !!q('.katex'),
      mermaid: !!q('svg[id^="mermaid"], .mermaid svg, svg[aria-roledescription]'),
      imgLoaded: imgs.some((i) => i.naturalWidth === 2),
      audioSrc: audio?.currentSrc || audio?.src || '',
      videoSrc: video?.currentSrc || video?.src || '',
      pdfCanvas: !!q('.pdf-embed-frame canvas'),
      pdfError: q('.pdf-embed-error')?.textContent ?? '',
      rangeStatus: range.status,
      rangeHeader: range.headers.get('content-range'),
      blobOk,
      evalBlocked,
      workerOk,
      katexFont: await document.fonts.ready.then(() => [...document.fonts].filter((f) => /KaTeX/.test(f.family) && f.status === 'loaded').length),
    };
  });
  await shoot(page, app, '02-csp-reading');
  expect(probe.katex).toBe(true);
  expect(probe.mermaid).toBe(true);
  expect(probe.imgLoaded).toBe(true);
  expect(probe.audioSrc).toMatch(/^vault:\/\//);
  expect(probe.videoSrc).toMatch(/^vault:\/\//);
  expect(probe.pdfError).toBe('');
  expect(probe.pdfCanvas).toBe(true);
  expect(probe.rangeStatus).toBe(206);
  expect(probe.rangeHeader).toBe('bytes 0-9/8044');
  expect(probe.blobOk).toBe(true);
  expect(probe.workerOk).toBe(true);
  expect(probe.evalBlocked).toBe(true);
  expect(probe.katexFont).toBeGreaterThan(0);
  // DOMPurify parses sanitized HTML at startup and Chromium reports an inline handler it strips anyway
  // (index bundle, `_initDocument`). It is harmless and blocked, so only unexpected violations fail here.
  const violations = (await page.evaluate(() => (window as unknown as { __viol: string[] }).__viol)).filter((v) => !/^script-src-attr inline|^script-src eval|^ONATTR/.test(v));
  expect(violations).toEqual([]);
  const cspErrors = logs.filter((l) => /Content Security Policy|Refused to/i.test(l) && !/inline event handler|unsafe-eval/.test(l));
  expect(cspErrors).toEqual([]);
});

test('web viewer https iframes are allowed by the policy', async () => {
  const { page, logs } = ctx;
  logs.length = 0;
  const blocked = await page.evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        document.addEventListener('securitypolicyviolation', (e) => resolve(`${e.violatedDirective} ${e.blockedURI}`), { once: true });
        const f = document.createElement('iframe');
        f.src = 'https://example.invalid/';
        document.body.appendChild(f);
        setTimeout(() => {
          f.remove();
          resolve(null);
        }, 1500);
      }),
  );
  expect(blocked).toBeNull();
});

test('a redirect inside an embedded page stays in its frame and opens no browser', async () => {
  const { page, app } = ctx;
  await app.evaluate(({ shell, BrowserWindow }) => {
    const seen = { opened: [] as string[], redirected: [] as string[] };
    (globalThis as unknown as { __redirectProbe: typeof seen }).__redirectProbe = seen;
    shell.openExternal = async (url: string) => { seen.opened.push(url); };
    BrowserWindow.getAllWindows()[0].webContents.on('did-redirect-navigation', (_e, url) => { seen.redirected.push(url); });
  });
  await page.route('https://redirect.invalid/**', (route) => route.fulfill({ status: 302, headers: { location: 'https://landed.invalid/page?hidenav=true' } }));
  await page.route('https://landed.invalid/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>landed</p>' }));
  await page.evaluate(() => {
    const f = document.createElement('iframe');
    f.id = 'redirect-probe';
    f.src = 'https://redirect.invalid/start';
    document.body.appendChild(f);
  });
  const probe = () => app.evaluate(() => (globalThis as unknown as { __redirectProbe: { opened: string[]; redirected: string[] } }).__redirectProbe);
  await expect.poll(async () => (await probe()).redirected).toEqual(['https://landed.invalid/page?hidenav=true']);
  expect((await probe()).opened).toEqual([]);
  await page.evaluate(() => document.getElementById('redirect-probe')!.remove());
  await page.unroute('https://redirect.invalid/**');
  await page.unroute('https://landed.invalid/**');
});

test('window.tesseraNative exposes no Node primitives', async () => {
  const { page } = ctx;
  const probe = await page.evaluate(() => {
    const n = window.tesseraNative as unknown as Record<string, unknown>;
    const walk = (o: unknown, path: string, out: string[]) => {
      if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`, out);
      else out.push(`${path}:${typeof o}`);
    };
    const shape: string[] = [];
    walk(n, 'tesseraNative', shape);
    return {
      shape,
      globals: ['require', 'process', 'Buffer', 'module', '__dirname', 'ipcRenderer', 'electron'].filter((g) => g in window),
      keys: Object.keys(n),
    };
  });
  expect(probe.globals).toEqual([]);
  expect(probe.keys.sort()).toEqual(['fs', 'git', 'notifications', 'obsidianLinks', 'onCommand', 'onFlushRequest', 'onOpenUrl', 'openExternal', 'pendingUrls', 'platform', 'printDiagramPdf', 'readAloud', 'releaseMemory', 'remote', 'setMenuKeymap', 'setVibrancy', 'setWindowAppearance', 'stopUrls', 'sync', 'terminal', 'vaults']);
  expect(probe.shape.every((s) => /:(function|string)$/.test(s))).toBe(true);
  // Path traversal through the IPC surface is refused in the main process.
  const escape = await page.evaluate(async () => {
    const id = (await window.tesseraNative!.vaults.list())[0].id;
    return window.tesseraNative!.fs.readText(id, '../../../../etc/hosts').then(() => 'read', (e: Error) => e.message);
  });
  expect(escape).toMatch(/escapes vault|EACCES/);
});

test('menu commands exist and each shortcut runs exactly once', async () => {
  const { page, app } = ctx;
  await expect.poll(() => app.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()!.items.flatMap((item) => item.submenu?.items ?? []);
    return [
      items.find((item) => item.label === 'Go to File...')?.accelerator ?? null,
      items.find((item) => item.label === 'Switch Vault...')?.accelerator ?? null,
    ];
  })).toEqual([expect.stringMatching(/^(Cmd|Command|Ctrl)\+O$/i), null]);
  const missing = await app.evaluate(async ({ Menu }) => {
    const out: string[] = [];
    const registered: string[] = [];
    const walk = (items: Electron.MenuItem[]) => {
      for (const it of items) {
        if (it.submenu) walk(it.submenu.items);
        if (it.accelerator && it.registerAccelerator !== false && it.role !== 'about') registered.push(`${it.role ?? it.label}=${it.accelerator}`);
      }
    };
    walk(Menu.getApplicationMenu()!.items);
    out.push(...registered);
    return out;
  });
  const ids = await page.evaluate(() => window.__tessera!.commands.list().map((c) => c.id));
  const menuSrc = readFileSync(join(ROOT, 'src/platform/menuCommands.ts'), 'utf8');
  const used = [...menuSrc.matchAll(/^\s+\w+: '([a-z-]+:[a-z-]+)',$/gm)].map((m) => m[1]);
  expect(used.length).toBeGreaterThan(10);
  expect(used.filter((id) => !ids.includes(id))).toEqual([]);
  // Natively registered accelerators must not collide with the resolved web keymap.
  // Canvas and diagram undo, redo and select all share the native Edit keys on purpose: they apply only while a canvas or diagram has focus.
  console.log('native accelerators:', missing.join(', '));
  const webKeys = await page.evaluate(() => window.__tessera!.commands.resolved().filter((b) => b.command && b.chords.length === 1 && !b.command.startsWith('canvas:') && !['diagrams:undo', 'diagrams:redo', 'diagrams:select-all'].includes(b.command)).map((b) => b.key));
  const MOD: Record<string, string> = { cmdorctrl: 'meta', commandorcontrol: 'meta', cmd: 'meta', command: 'meta', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift' };
  const canonical = (acc: string) => {
    const parts = acc.toLowerCase().split('+');
    const key = parts.pop()!;
    const mods = new Set(parts.map((p) => MOD[p] ?? p));
    return [...['ctrl', 'shift', 'alt', 'meta'].filter((m) => mods.has(m)), key === 'plus' ? '=' : key].join('+');
  };
  const owners = await page.evaluate(() => window.__tessera!.commands.resolved().filter((b) => b.chords.length === 1).map((b) => `${b.key}:${b.command}`));
  const clashes = missing.filter((m) => webKeys.includes(canonical(m.slice(m.indexOf('=') + 1))))
    .map((m) => `${m} (${owners.filter((o) => o.startsWith(canonical(m.slice(m.indexOf('=') + 1)) + ':')).join(' ')})`);
  // Cmd+H stays macOS "Hide". Paste and Match Style is the native half of editor:paste-plain, which
  // lets the event through. Close Window (Shift+Cmd+W) is the role's own key. The developer tools
  // item exists only in an unpackaged run, where its key off macOS is Ctrl+Shift+I.
  expect(clashes.filter((c) => !/^(hide|pasteAndMatchStyle|close|toggledevtools)=/.test(c))).toEqual([]);

  await page.evaluate(() => {
    const w = window as unknown as { __fired: string[] };
    w.__fired = [];
    window.__tessera!.commands.on('executed', (id) => w.__fired.push(id));
  });
  const cases: [string, string][] = [
    ['ControlOrMeta+n', 'app:new-note'],
    ['ControlOrMeta+o', 'switcher:open'],
    ['ControlOrMeta+p', 'switcher:open'],
    ['ControlOrMeta+Shift+p', 'command-palette:open'],
    ['ControlOrMeta+t', 'workspace:new-tab'],
    ['ControlOrMeta+,', 'app:open-settings'],
    ['ControlOrMeta+w', 'workspace:close'],
  ];
  for (const [key, id] of cases) {
    await page.keyboard.press('Escape');
    await page.evaluate(() => ((window as unknown as { __fired: string[] }).__fired.length = 0));
    await page.keyboard.press(key);
    await page.waitForTimeout(400);
    const fired = await page.evaluate(() => (window as unknown as { __fired: string[] }).__fired);
    expect(fired, key).toEqual([id]);
  }
  expect(app.windows().length).toBe(1);
  await page.keyboard.press('Escape');
});

test('Cmd+Z undoes typing in the editor through the native Edit menu', async () => {
  const { page } = ctx;
  await page.evaluate(() => window.__tessera!.workspace.openFile('Renamed note.md', { state: { mode: 'live' } }));
  const content = page.locator('.cm-content:visible').first();
  await content.click({ timeout: 5000 });
  await page.keyboard.press(DOC_END);
  await page.keyboard.type(' UNDOME');
  await expect(content).toContainText('UNDOME');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(content).not.toContainText('UNDOME');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(content).toContainText('UNDOME');
  await page.keyboard.press('ControlOrMeta+a');
  expect(await page.evaluate(() => window.getSelection()?.toString().length ?? 0)).toBeGreaterThan(5);
});

test('native menu clicks run the matching command once', async () => {
  const { page, app } = ctx;
  await page.evaluate(() => {
    const w = window as unknown as { __fired: string[] };
    w.__fired = [];
  });
  await app.evaluate(({ Menu, BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].focus();
    const find = (items: Electron.MenuItem[], label: string): Electron.MenuItem | null => {
      for (const it of items) {
        if (it.label === label) return it;
        const hit = it.submenu ? find(it.submenu.items, label) : null;
        if (hit) return hit;
      }
      return null;
    };
    find(Menu.getApplicationMenu()!.items, 'Command Palette...')!.click();
  });
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => (window as unknown as { __fired: string[] }).__fired)).toEqual(['command-palette:open']);
  await page.keyboard.press('Escape');
});

test('dark mode and the title bar inset', async () => {
  const { page, app } = ctx;
  await openFile(page, 'CSP note.md');
  // Playwright pins prefers-color-scheme to light, so the OS appearance is emulated rather than set through nativeTheme.
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => window.__tessera!.commands.execute('theme:use-system'));
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => document.documentElement.className)).toContain('theme-dark');
  await shoot(page, app, '03-workspace-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  const inset = await page.evaluate(() => {
    const tab = document.querySelector('.ws-group.is-top-left .ws-tabstrip, .ws-ribbon-items') as HTMLElement | null;
    const r = tab?.getBoundingClientRect();
    return { dataset: document.documentElement.dataset.titlebar, mac: document.body.classList.contains('is-electron-mac'), x: r?.x ?? -1, y: r?.y ?? -1 };
  });
  // Only macOS draws the window buttons inside the page; elsewhere the window manager's title bar holds them.
  expect(inset.mac).toBe(process.platform === 'darwin');
  expect(inset.dataset).toBe(process.platform === 'darwin' ? 'inset' : 'native');
});

test('no unexpected console errors', async () => {
  const noise = ctx.logs.filter((l) => !/Electron Security Warning|Autofill|DevTools/i.test(l));
  expect(noise).toEqual([]);
});

// Last in the shared-window group: Playwright keeps waiting for the blocked navigation, which stalls later locator actions.
test('links and navigation never replace the app window', async () => {
  const { page, app } = ctx;
  const opened: string[] = [];
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    (shell as unknown as { openExternal: (u: string) => Promise<void> }).openExternal = async (u: string) => void g.__opened.push(u);
  });
  const before = page.url();
  await page.evaluate(() => {
    const a = document.createElement('a');
    a.href = 'https://example.com/clicked';
    a.target = '_blank';
    a.id = 'test-link';
    a.textContent = 'x';
    document.body.appendChild(a);
    a.click();
    window.open('https://example.com/window-open', '_blank');
  });
  await page.evaluate(() => {
    location.href = 'https://example.com/navigate';
  });
  await page.waitForTimeout(500);
  opened.push(...(await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)));
  expect(page.url()).toBe(before);
  expect(opened).toEqual(expect.arrayContaining(['https://example.com/clicked', 'https://example.com/navigate']));
  expect(app.windows().length).toBe(1);
  await page.evaluate(() => document.getElementById('test-link')?.remove());
});

// Vault lifecycle uses its own app instances.
test.describe('vault lifecycle', () => {
  test('first launch shows the start screen; picker result is injectable', async () => {
    const userData = tempDir('userdata-lifecycle');
    const picked = tempDir('picked-vault');
    writeFileSync(join(picked, 'Hello.md'), '# Hello\n');
    seedVaultTheme(picked, '');
    const parent = tempDir('create-parent');
    let l = await launch({ userData, env: { TESSERA_TEST_PICK_FOLDER: picked } });
    await l.page.waitForSelector('.start-panel', { timeout: 30_000 });
    await expect(l.page.locator('html')).not.toHaveAttribute('data-theme-mosaic');
    await shoot(l.page, l.app, '04-start-screen');
    await l.page.getByText('Open folder as vault').click();
    await waitForWorkspace(l.page);
    await expect(l.page.locator('.fx-row[data-path="Hello.md"]')).toBeVisible();
    await l.app.close();

    // Last vault reopens at the next launch.
    l = await launch({ userData });
    await waitForWorkspace(l.page);
    await expect(l.page.locator('.fx-row[data-path="Hello.md"]')).toBeVisible();

    // Create a vault through the real flow; the parent folder comes from the injected picker.
    await l.app.close();
    l = await launch({ userData, env: { TESSERA_TEST_PICK_FOLDER: parent } });
    await waitForWorkspace(l.page);
    await l.page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
    await l.page.waitForSelector('.start-panel', { timeout: 15_000 });
    await l.page.getByText('Create new vault').click();
    await l.page.locator('input').first().fill('Fresh vault');
    await l.page.keyboard.press('Enter');
    await waitForWorkspace(l.page);
    expect(existsSync(join(parent, 'Fresh vault'))).toBe(true);
    expect(await l.page.title()).toContain('Fresh vault');
    await l.page.evaluate(async () => {
      const { settings } = window.__tessera!;
      settings.set('appearance', 'themeName', '');
      await settings.flush();
    });
    await expect(l.page.locator('html')).not.toHaveAttribute('data-theme-mosaic');

    // Open the first vault in a second window.
    const firstId = await l.page.evaluate(async () => (await window.tesseraNative!.vaults.list()).find((v) => v.name !== 'Fresh vault')!.id);
    const second = l.app.waitForEvent('window');
    await l.page.evaluate((id) => window.tesseraNative!.vaults.openInNewWindow(id), firstId);
    const w2 = await second;
    await waitForWorkspace(w2);
    await expect(w2.locator('.fx-row[data-path="Hello.md"]')).toBeVisible();
    expect(l.app.windows().length).toBe(2);
    await shoot(w2, l.app, '05-second-window');
    await l.app.close();

    // Switch vault: leave the vault, pick another from the list.
    l = await launch({ userData });
    await waitForWorkspace(l.page);
    await l.page.locator('.ws-status').click({ position: { x: 2, y: 2 } });
    await l.page.keyboard.press('ControlOrMeta+k');
    await expect(l.page.locator('.kb-chord-status')).toBeVisible();
    await l.page.keyboard.press('ControlOrMeta+o');
    await l.page.waitForSelector('.start-panel');
    await l.page.locator('.start-vault', { hasText: 'Fresh vault' }).click();
    await waitForWorkspace(l.page);
    expect(await l.page.title()).toContain('Fresh vault');
    await l.app.close();
  });

  test('window bounds persist across launches', async () => {
    const userData = tempDir('userdata-bounds');
    const v = tempDir('bounds-vault');
    mkdirSync(v, { recursive: true });
    writeFileSync(join(v, 'a.md'), '# a\n');
    let l = await launch({ userData, vault: v });
    await waitForWorkspace(l.page);
    await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setBounds({ x: 120, y: 90, width: 900, height: 640 }));
    await l.page.waitForTimeout(900);
    await l.app.close();
    l = await launch({ userData, vault: v });
    await waitForWorkspace(l.page);
    const b = await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
    expect(b).toEqual({ x: 120, y: 90, width: 900, height: 640 });
    await l.app.close();
  });
});
