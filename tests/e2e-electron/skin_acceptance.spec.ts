import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';

/*
 * Skin acceptance in the Electron shell, for the options the browser spec cannot reach: traffic-light
 * inset, source control and diff cards, the commit strip, the start screen's drag regions, reopening a
 * vault with its skin, and the vibrancy call. Vaults are throwaway git repositories under $TMPDIR with no
 * remote and invented notes; no real vault is opened.
 */

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });

const SKINS = ['editorial', 'instrument', 'mosaic'] as const;
type Skin = (typeof SKINS)[number];
const kebab = (key: string) => key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
const manifest = (id: Skin) => JSON.parse(readFileSync(join(process.cwd(), 'docs/skins', id, 'manifest.json'), 'utf8')) as { tessera: { layout: Record<string, string> } };
const expectedAttrs = (id: Skin) => Object.fromEntries(Object.entries(manifest(id).tessera.layout).map(([k, v]) => [kebab(k), v]));

const body = (tag: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `Reading ${from + i} of the ${tag} survey at Lantern Shoal.`);

/** A git repository of invented notes, no remote. Alpha.md has two sections so a change in each gives two hunks. */
function makeRepo(): { vault: string; alpha: string[] } {
  const vault = join(tempDir('skin-accept'), 'Lantern Shoal vault');
  mkdirSync(join(vault, 'Fieldwork'), { recursive: true });
  mkdirSync(join(vault, 'Habitats'), { recursive: true });
  const alpha = ['# Alpha survey', '', '## Tide log', ...body('tide', 1, 24), '', '## Salinity record', ...body('salinity', 1, 24), ''];
  writeFileSync(join(vault, 'Fieldwork/Alpha survey.md'), alpha.join('\n'));
  writeFileSync(join(vault, 'Fieldwork/Beta shelf.md'), '# Beta shelf\n\nA short note linking [[Alpha survey]] and [[Copper pool]].\n');
  writeFileSync(join(vault, 'Habitats/Copper pool.md'), '# Copper pool\n\nA second invented note.\n');
  git(vault, 'init', '-b', 'main');
  git(vault, 'add', '-A');
  git(vault, 'commit', '-m', 'Initial notes');
  const changed = [...alpha];
  changed[5] = 'Reading 3 of the tide survey was revised after the second pass.';
  changed[33] = 'Reading 7 of the salinity survey was revised after the second pass.';
  writeFileSync(join(vault, 'Fieldwork/Alpha survey.md'), changed.join('\n'));
  return { vault, alpha };
}

const errorsOf = (l: Launched) => l.logs.filter((x) => x.startsWith('error:') || x.startsWith('pageerror:'));
const layoutAttrs = (page: Page) =>
  page.evaluate(() => Object.fromEntries([...document.documentElement.attributes].filter((a) => a.name.startsWith('data-layout-')).map((a) => [a.name.slice(12), a.value])));

async function applySkin(page: Page, skin: Skin): Promise<void> {
  await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'themeName', `builtin:${s}`), skin);
  await expect.poll(() => layoutAttrs(page), { timeout: 15_000 }).toEqual(expectedAttrs(skin));
  if (skin === 'mosaic') await expect(page.locator('html')).toHaveAttribute('data-theme-mosaic', '');
  else await page.waitForFunction(() => (document.getElementById('tessera-theme')?.textContent ?? '').length > 100);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.waitForTimeout(600);
}

test.skip(process.platform !== 'darwin', 'the traffic-light and vibrancy checks are macOS-only');

for (const skin of SKINS) {
  test.describe(`${skin} in Electron`, () => {
    test.describe.configure({ mode: 'serial' });
    let l: Launched;
    let repo: ReturnType<typeof makeRepo>;

    test.beforeAll(async () => {
      repo = makeRepo();
      l = await launch({ vault: repo.vault, env: GIT_ENV });
      await waitForWorkspace(l.page);
    });
    test.afterAll(async () => {
      await l?.app.close().catch(() => undefined);
    });

    test('applies the skin and starts without console errors', async () => {
      await applySkin(l.page, skin);
      await l.page.evaluate(() => window.__tessera!.workspace.openFile('Fieldwork/Alpha survey.md'));
      await l.page.waitForSelector('.cm-content');
      expect(errorsOf(l), 'console errors since launch').toEqual([]);
    });

    test('traffic-light inset is respected: no sidebar header content under the window buttons', async () => {
      const r = await l.page.evaluate(() => {
        // The macOS window buttons sit at x 16, y 18 (electron/main.ts trafficLightPosition) and span about 52 by 14 px.
        const box = { left: 12, top: 12, right: 76, bottom: 36 };
        const overlaps = (rect: DOMRect) => rect.width >= 1 && rect.height >= 1 && rect.left < box.right && rect.right > box.left && rect.top < box.bottom && rect.bottom > box.top;
        // Controls count by their box; text counts by where its glyphs are, not by the box of the element holding it.
        const hits: string[] = [];
        for (const e of document.querySelectorAll('body *')) {
          const cs = getComputedStyle(e);
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
          const name = `${e.tagName.toLowerCase()}.${typeof e.className === 'string' ? e.className : ''}`;
          if (e.matches('button, [role=button], [role=tab], input, a, .icon-btn, svg') && overlaps(e.getBoundingClientRect())) hits.push(name);
          for (const n of e.childNodes) {
            if (n.nodeType !== 3 || !(n.textContent ?? '').trim()) continue;
            const r = document.createRange();
            r.selectNodeContents(n);
            if (overlaps(r.getBoundingClientRect())) hits.push(`${name} text "${(n.textContent ?? '').trim().slice(0, 20)}"`);
          }
        }
        const ribbonShown = !!document.querySelector('.ws-ribbon') && getComputedStyle(document.querySelector('.ws-ribbon')!).display !== 'none';
        const views = [...document.querySelectorAll<HTMLElement>('.ws-ribbon .ws-ribbon-btn')].map((b) => b.dataset.ribbonItem);
        const ribbonWidth = document.querySelector('.ws-ribbon')?.getBoundingClientRect().width ?? 0;
        const head = document.querySelector('.ws-sidebar.is-left .ws-pane-tabs, .ws-sidebar.is-left .ws-sidebar-head');
        return { hits, ribbonShown, views, ribbonWidth, headLeft: head ? Math.round(head.getBoundingClientRect().left) : null, mac: document.body.classList.contains('is-electron-mac'), pad: document.querySelector('.ws-sidebar.is-left .ws-pane-tabs') ? getComputedStyle(document.querySelector('.ws-sidebar.is-left .ws-pane-tabs')!).paddingLeft : null };
      });
      console.log(`traffic-light probe ${skin}: ${JSON.stringify(r)}`);
      expect(r.mac, 'macOS Electron class on <body>').toBe(true);
      expect(r.ribbonShown, 'the ribbon shows in every skin').toBe(true);
      expect(r.ribbonWidth).toBe(48);
      expect(r.views).toEqual(['view:file-explorer', 'view:search', 'view:bookmarks', 'view:tags', 'view:git', 'graph', 'action:home', 'manage']);
      expect(r.hits, 'elements with content under the window buttons').toEqual([]);
    });

    test('source control pane and a diff open', async () => {
      const { page } = l;
      await page.waitForFunction(() => !!window.__tessera!.commands.get('git:open'), null, { timeout: 30_000 });
      await page.evaluate(() => window.__tessera!.commands.execute('git:open'));
      await page.waitForSelector('.gs');
      await expect(page.locator('.gs-file', { hasText: 'Alpha survey.md' })).toBeVisible({ timeout: 15_000 });
      await page.locator('.gs-file', { hasText: 'Alpha survey.md' }).click();
      await expect(page.locator('.gd-hunk')).toHaveCount(2, { timeout: 15_000 });
      await expect(page.locator('.gd-line.gd-add').first()).toBeVisible();
      const cards = page.locator('.gd.is-cards');
      if (skin === 'mosaic') {
        await expect(cards).toHaveCount(1);
        const addBackground = await cards.evaluate((el) => getComputedStyle(el).getPropertyValue('--diff-add-bg').trim());
        const dark = await page.locator('html').evaluate((el) => el.classList.contains('theme-dark'));
        expect(addBackground).toBe(dark ? '#17312a' : '#e3f1e8');
        await expect(page.locator('.gd-card-sep').first()).toBeVisible();
        await expect(page.locator('.gd-card-sep').first()).toContainText(/\d+ unchanged lines?/);
        const titles = await page.locator('.gd-hunk-title').allTextContents();
        expect(titles.map((t) => t.trim()), 'cards are titled by the nearest heading').toEqual(['Tide log', 'Salinity record']);
        const geo = await page.evaluate(() => {
          const h = [...document.querySelectorAll('.gd-hunk')].map((e) => getComputedStyle(e));
          return { radius: h[0].borderTopLeftRadius, border: h[0].borderTopWidth };
        });
        expect(parseFloat(geo.radius), 'card corners are rounded').toBeGreaterThan(0);
      } else {
        await expect(cards, 'plain diff without the cards option').toHaveCount(0);
        await expect(page.locator('.gd-card-sep')).toHaveCount(0);
      }
      expect(errorsOf(l), 'console errors after opening source control').toEqual([]);
    });

    if (skin === 'mosaic') {
      test('the commit strip renders after a commit', async () => {
        const { page } = l;
        git(repo.vault, 'add', 'Fieldwork/Alpha survey.md');
        await page.evaluate(() => window.__tessera!.commands.execute('git:refresh'));
        await expect(page.locator('.gs-group', { hasText: 'Staged changes' })).toBeVisible({ timeout: 10_000 });
        await page.locator('.gs-message').fill('Revise two readings');
        await page.locator('.gs-message').press('ControlOrMeta+Enter');
        await expect.poll(() => git(repo.vault, 'log', '-1', '--format=%s').trim(), { timeout: 10_000 }).toBe('Revise two readings');
        await page.evaluate(() => window.__tessera!.commands.execute('git:refresh'));
        await expect(page.locator('.cs-strip')).toBeVisible({ timeout: 15_000 });
        await expect(page.locator('.cs-strip .cs-tile').first()).toBeVisible();
        await expect.poll(() => page.locator('.cs-strip .cs-tile').count(), { message: 'a tile per commit, the new one included', timeout: 15_000 }).toBe(2);
        await expect(page.locator('.cs-head')).toContainText('2 commits');
      });
    }

    test('closing the vault shows the skin start screen, with drag regions', async () => {
      const { page } = l;
      await page.evaluate(() => window.__tessera!.settings.flush());
      await page.evaluate(() => window.__tessera!.commands.execute('app:switch-vault'));
      await page.waitForSelector('.start-vault[data-vault]', { timeout: 15_000 });
      const variant = manifest(skin).tessera.layout.startScreen;
      await expect(page.locator('html')).toHaveAttribute('data-layout-start-screen', variant);
      if (skin === 'mosaic') await expect(page.locator('html')).toHaveAttribute('data-theme-mosaic', '');
      else await expect(page.locator('#tessera-start-theme')).toBeAttached();
      await page.waitForTimeout(600);
      const probe = await page.evaluate(() => {
        const rgb = (v: string) => {
          const c = document.createElement('canvas').getContext('2d')!;
          c.fillStyle = v;
          c.fillRect(0, 0, 1, 1);
          return [...c.getImageData(0, 0, 1, 1).data].join(',');
        };
        const region = (e: Element | null): string => {
          for (let n: Element | null = e; n; n = n.parentElement) {
            const v = getComputedStyle(n).getPropertyValue('-webkit-app-region');
            if (v === 'drag' || v === 'no-drag') return v;
          }
          return 'none';
        };
        const start = getComputedStyle(document.querySelector('.start')!);
        const interactive = [...document.querySelectorAll('button, a, .start-vault, input')].filter((e) => e.getBoundingClientRect().width > 0);
        const noDragBad = interactive.filter((e) => region(e) !== 'no-drag').map((e) => `${e.tagName.toLowerCase()}.${e.className}`);
        // Sample a grid of points; an empty point is one whose element is not interactive or inside an interactive control.
        const empty: { x: number; y: number; region: string }[] = [];
        for (let x = 20; x < innerWidth; x += 60) {
          for (let y = 20; y < innerHeight; y += 60) {
            const el = document.elementFromPoint(x, y);
            if (!el || el.closest('button, a, .start-vault, input, .start-keys, .start-readout dd, .start-readout dt, h1, p')) continue;
            empty.push({ x, y, region: region(el) });
          }
        }
        return {
          bg: rgb(start.backgroundColor === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : start.backgroundColor),
          token: rgb(start.getPropertyValue('--bg-primary').trim()),
          noDragBad,
          emptyCount: empty.length,
          emptyDrag: empty.filter((p) => p.region === 'drag').length,
          emptyNoDrag: empty.filter((p) => p.region !== 'drag').slice(0, 5),
          stripNoDrag: empty.filter((p) => p.y < 28 && p.region !== 'drag').slice(0, 5),
        };
      });
      console.log(`start probe ${skin}: ${JSON.stringify(probe)}`);
      expect(probe.noDragBad, 'every control on the start screen is no-drag').toEqual([]);
      expect(probe.emptyCount).toBeGreaterThan(5);
      // The console and title page are full-window layouts: every empty area moves the window. The mosaic start screen is a card
      // on a drag surface, like the standard one, so its card interior is not a drag region; its title bar strip still is.
      if (variant === 'console' || variant === 'title-page') expect(probe.emptyNoDrag, 'empty areas of the start screen are draggable').toEqual([]);
      expect(probe.stripNoDrag, 'the title bar strip is draggable').toEqual([]);
      expect(probe.emptyDrag, 'some empty area is a drag region').toBeGreaterThan(0);
      expect(probe.token, 'start screen carries the skin --bg-primary').not.toBe('0,0,0,0');
      await page.screenshot({ path: join(process.env.TMPDIR ?? '/tmp', `skin-accept-start-${skin}.png`) });
    });

    test('reopening the vault restores the skin, also after a relaunch', async () => {
      const { page } = l;
      await page.locator('.start-vault[data-vault]').first().click();
      await waitForWorkspace(page);
      await expect.poll(() => layoutAttrs(page), { timeout: 15_000 }).toEqual(expectedAttrs(skin));
      expect(await page.evaluate(() => window.__tessera!.settings.store.appearance.themeName)).toBe(`builtin:${skin}`);
      await page.evaluate(() => window.__tessera!.settings.flush());
      const userData = l.userData;
      await l.app.close();
      l = await launch({ vault: repo.vault, userData, env: GIT_ENV });
      await waitForWorkspace(l.page);
      await expect.poll(() => layoutAttrs(l.page), { timeout: 15_000 }).toEqual(expectedAttrs(skin));
      expect(errorsOf(l), 'console errors after relaunch').toEqual([]);
    });
  });
}

test.describe('vibrancy', () => {
  test('turning the option on and off calls the native window API and does not throw', async () => {
    const { vault } = makeRepo();
    const l = await launch({ vault, env: GIT_ENV });
    await waitForWorkspace(l.page);
    await l.page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'light'));
    // Record the window's setVibrancy calls in the main process; vibrancy itself cannot be judged without a screen.
    await l.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const g = globalThis as unknown as { __vibrancyCalls: (string | null)[] };
      g.__vibrancyCalls = [];
      const orig = win.setVibrancy.bind(win);
      win.setVibrancy = ((type: Parameters<typeof orig>[0]) => {
        g.__vibrancyCalls.push(type as string | null);
        return orig(type);
      }) as typeof win.setVibrancy;
    });
    const set = (v: string) => l.page.evaluate((value) => window.__tessera!.settings.set('appearance', 'layout', { vibrancy: value } as never), v);
    await set('sidebar');
    await expect(l.page.locator('html')).toHaveClass(/has-vibrancy/);
    await expect.poll(() => l.app.evaluate(() => (globalThis as unknown as { __vibrancyCalls: unknown[] }).__vibrancyCalls)).toContain('sidebar');
    await set('off');
    await expect(l.page.locator('html')).not.toHaveClass(/has-vibrancy/);
    await expect.poll(() => l.app.evaluate(() => (globalThis as unknown as { __vibrancyCalls: unknown[] }).__vibrancyCalls)).toContain(null);
    await expect.poll(() => l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase())).toBe('#efefec');
    expect(errorsOf(l), 'no console errors while toggling').toEqual([]);
    await l.app.close();
  });
});
