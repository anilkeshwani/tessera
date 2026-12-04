import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect, ORIGIN } from './harness';

/**
 * Shared steps for the qa_* specs. Flows go through the UI; `window.__tessera` is used only to
 * seed synthetic notes and to read back what the UI wrote.
 */
export async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

export async function seed(page: Page, files: Record<string, string>): Promise<void> {
  await page.evaluate(async (f) => {
    const app = window.__tessera!;
    for (const [p, t] of Object.entries(f)) {
      const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
      if (dir && !app.vault.exists(dir)) await app.vault.createFolder(dir).catch(() => {});
      if (app.vault.exists(p)) await app.vault.modify(p, t);
      else await app.vault.create(p, t);
    }
    await app.metadata.ready;
    await (app.metadata as unknown as { idle?: () => Promise<void> }).idle?.();
  }, files);
  await page.waitForTimeout(100);
}

export const read = (page: Page, path: string): Promise<string | null> =>
  page.evaluate(async (p) => (window.__tessera!.vault.exists(p) ? window.__tessera!.vault.read(p) : null), path);

export const exists = (page: Page, path: string): Promise<boolean> => page.evaluate((p) => window.__tessera!.vault.exists(p), path);

export const activeFile = (page: Page): Promise<string | null> => page.evaluate(() => window.__tessera!.workspace.activeFile());

export const isMobile = (page: Page): Promise<boolean> => page.evaluate(() => document.body.classList.contains('is-mobile'));

export async function mod(page: Page): Promise<string> {
  const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent));
  return apple ? 'Meta' : 'Control';
}

/** Screenshot to test-results/qa/<project>-<area>-<step>.png, optionally clipped to a locator. */
export async function shot(page: Page, info: TestInfo, name: string, target?: Locator): Promise<void> {
  await page.waitForTimeout(150);
  const path = `test-results/qa/${info.project.name}-${name}.png`;
  if (target) await target.screenshot({ path });
  else await page.screenshot({ path });
}

/** Makes the file explorer visible: the left drawer on phones, the left sidebar on desktop. */
export async function showExplorer(page: Page): Promise<void> {
  if (await isMobile(page)) {
    if (!(await page.locator('.mb-drawer.is-open .fx').count())) {
      await page.click('[data-testid=mobile-left]');
      // Let the slide-in transition finish so hit-tests land on the rows.
      await page.waitForTimeout(450);
    }
    await expect(page.locator('.fx-tree').first()).toBeVisible();
  } else {
    await expect(page.locator('.fx-tree').first()).toBeVisible();
  }
}

/** Opens a note the way a user would: through the quick switcher. */
export async function openViaSwitcher(page: Page, query: string, expectPath?: string): Promise<void> {
  await openPalette(page, 'switcher');
  await page.keyboard.type(query);
  await expect(page.locator('.suggest-item').first()).toBeVisible();
  await page.keyboard.press('Enter');
  if (expectPath) await expect.poll(() => activeFile(page)).toBe(expectPath);
  await page.waitForTimeout(300);
}

/** Opens the command palette or quick switcher with its hotkey on desktop, the navbar on phones. */
export async function openPalette(page: Page, which: 'commands' | 'switcher'): Promise<void> {
  if (await isMobile(page)) {
    if (which === 'switcher') await page.click('.mb-nav-plus');
    else {
      await page.click('.mb-navbar button[aria-label="Menu"]');
      await pickMenu(page, /command palette/i);
    }
  } else {
    const m = await mod(page);
    await page.locator('.ws-status').click({ position: { x: 2, y: 2 } }).catch(() => {});
    await page.keyboard.press(which === 'switcher' ? `${m}+p` : `${m}+Shift+p`);
  }
  await expect(page.locator('.suggest-input')).toBeFocused();
}

/** Runs a command by name through the palette, as a user would. */
export async function runCommand(page: Page, name: string): Promise<void> {
  await openPalette(page, 'commands');
  await page.keyboard.type(name);
  await expect(page.locator('.suggest-item').first()).toContainText(name, { ignoreCase: true });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
}

/** The editor of the active leaf. */
export const editor = (page: Page): Locator => page.locator('.ws-group.is-active .ws-leaf:visible .cm-content, .mb-main .ws-leaf:visible .cm-content').first();

/** Places the caret at the end of the document and types. */
export async function typeAtEnd(page: Page, text: string): Promise<void> {
  const ed = editor(page);
  await ed.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text);
}

/** Dispatches a one-finger touch drag through CDP, which fires real TouchEvents. */
export async function swipe(page: Page, from: { x: number; y: number }, to: { x: number; y: number }, steps = 8): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const pt = (x: number, y: number) => [{ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 }];
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(from.x, from.y) });
  for (let i = 1; i <= steps; i++) {
    const x = from.x + ((to.x - from.x) * i) / steps;
    const y = from.y + ((to.y - from.y) * i) / steps;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(x, y) });
    await page.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Holds one finger still for `ms`, which opens long-press menus. */
export async function longPress(page: Page, target: Locator, ms = 700): Promise<void> {
  const box = (await target.boundingBox())!;
  const x = box.x + Math.min(30, box.width / 2);
  const y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
  await page.waitForTimeout(ms);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

/** Opens the row's context menu: right-click on desktop, long-press on phones. */
export async function contextMenu(page: Page, target: Locator): Promise<void> {
  if (await isMobile(page)) {
    // A drawer that is still sliding in would move the row out from under the finger.
    await target.scrollIntoViewIfNeeded();
    let last = '';
    await expect.poll(async () => { const now = JSON.stringify(await target.boundingBox()); const still = now === last; last = now; return still; }).toBe(true);
    await longPress(page, target);
  } else await target.click({ button: 'right' });
  await expect(page.locator('.menu, .sheet').first()).toBeVisible();
}

/** Picks an item from whichever menu is open (popup menu on desktop, sheet on phones). */
export async function pickMenu(page: Page, label: string | RegExp): Promise<void> {
  await page.locator('.menu-item, .sheet-row').filter({ hasText: label }).first().click();
}

/** Collects console errors and unhandled rejections; call `check()` at the end of a test. */
export function watchConsole(page: Page): { check: () => void } {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/blocked by Playwright|net::ERR_FAILED|Failed to load resource/.test(m.text())) problems.push(m.text());
  });
  return { check: () => expect(problems, 'console errors').toEqual([]) };
}

/** Elements under 40px in either dimension among visible, clickable controls inside `root`. */
export async function smallTargets(page: Page, root: string): Promise<string[]> {
  return page.evaluate((sel) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(`${sel} button, ${sel} [role=button], ${sel} .icon-btn`)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      if (r.width < 39.5 || r.height < 39.5) out.push(`${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 20)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    }
    return out;
  }, root);
}
