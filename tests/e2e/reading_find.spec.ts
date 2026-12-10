import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';
import { longNote } from './fixtures/wp2/long_note';

// Set READING_FIND_SHOTS_DIR to also save screenshots of the bar in both themes.
const SHOTS = process.env.READING_FIND_SHOTS_DIR;

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

/** A long note with a word that appears only twice, both far below the first screen. */
function noteWithSentinel(): { text: string; lines: number[] } {
  const out = longNote(4000).split('\n');
  const lines = [out.length - 200, out.length - 120];
  out.splice(lines[0], 0, 'A paragraph with the **Zephyrquill** marker in it.', '');
  out.splice(lines[1], 0, 'And a second zéphyrquill, spelled with an accent.', '');
  return { text: out.join('\n'), lines };
}

const reading = '.md-view[data-mode="reading"]';

/** Current-match range text, whether its section is rendered and whether it lies inside the scroller. */
const currentMatch = (page: Page) => page.evaluate((sel) => {
  const h = CSS.highlights.get('reading-find-current');
  const r = h ? ([...h] as Range[])[0] : undefined;
  if (!r) return null;
  const sec = r.startContainer.parentElement!.closest('.md-section')!;
  const box = r.getBoundingClientRect();
  const sc = document.querySelector(`${sel} .md-reading-scroll`)!.getBoundingClientRect();
  return {
    text: r.toString(),
    pending: sec.classList.contains('is-pending'),
    inView: box.height > 0 && box.top >= sc.top && box.bottom <= sc.bottom,
    all: CSS.highlights.get('reading-find')?.size ?? 0,
  };
}, reading);

test('find in reading view reaches matches in sections that are not rendered yet', async ({ app: page, isMobile }) => {
  test.skip(isMobile, 'desktop keyboard');
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await boot(page);
  const { text, lines } = noteWithSentinel();
  await page.evaluate((t) => window.__tessera!.vault.create('find/long.md', t), text);
  await page.evaluate(() => window.__tessera!.workspace.openFile('find/long.md', { state: { mode: 'reading' } }));
  await page.waitForSelector(`${reading} .md-section h2`);

  // The target section is still a placeholder: only find can have rendered it.
  const pending = await page.evaluate(([sel, line]) => {
    for (const s of document.querySelectorAll<HTMLElement>(`${sel} .md-rendered > .md-section`)) {
      if (Number(s.dataset.lineStart) <= line && Number(s.dataset.lineEnd) >= line) return s.classList.contains('is-pending');
    }
    return null;
  }, [reading, lines[1]] as const);
  expect(pending).toBe(true);

  await page.keyboard.press('ControlOrMeta+f');
  const input = page.locator(`${reading} .rf-bar .sp-input`);
  await expect(input).toBeFocused();
  await input.pressSequentially('zephyrquill');
  const count = page.locator(`${reading} .rf-bar .sp-count`);
  await expect(count).toHaveText('1 of 2');

  await input.press('Enter');
  await expect(count).toHaveText('2 of 2');
  await expect.poll(() => currentMatch(page)).toMatchObject({ text: 'zéphyrquill', pending: false, inView: true });

  // Wraps around, and Shift+Enter goes back.
  await input.press('Enter');
  await expect(count).toHaveText('1 of 2');
  await expect.poll(() => currentMatch(page)).toMatchObject({ text: 'Zephyrquill', pending: false, inView: true });
  await input.press('Shift+Enter');
  await expect(count).toHaveText('2 of 2');

  // The find-next and find-previous commands step the reading bar too.
  await page.evaluate(() => window.__tessera!.commands.execute('editor:find-next'));
  await expect(count).toHaveText('1 of 2');
  await page.evaluate(() => window.__tessera!.commands.execute('editor:find-previous'));
  await expect(count).toHaveText('2 of 2');

  // The default keys reach the bar from reading view, with focus inside it or on the page.
  const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
  const [nextKey, prevKey] = mac ? ['Meta+g', 'Meta+Shift+g'] : ['F3', 'Shift+F3'];
  await page.keyboard.press(nextKey);
  await expect(count).toHaveText('1 of 2');
  await page.keyboard.press(prevKey);
  await expect(count).toHaveText('2 of 2');
  await page.locator(`${reading} .md-rendered`).first().click({ position: { x: 5, y: 5 } });
  await page.keyboard.press(nextKey);
  await expect(count).toHaveText('1 of 2');
  await page.keyboard.press(prevKey);
  await expect(count).toHaveText('2 of 2');

  // Match case leaves only the lowercase spelling.
  await page.locator(`${reading} .rf-bar .sp-toggle`).click();
  await expect(count).toHaveText('1 of 1');
  await page.locator(`${reading} .rf-bar .sp-toggle`).click();
  await expect(count).toHaveText(/of 2$/);

  // A re-render after an edit runs the search again.
  await page.evaluate(async () => {
    const t = window.__tessera!;
    await t.vault.process('find/long.md', (s) => `Zephyrquill at the top.\n\n${s}`);
  });
  // The current match stays the same occurrence although a new one appeared above it.
  await expect(count).toHaveText('3 of 3');

  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.mouse.move(0, 0);
    await input.press('Enter');
    await input.press('Shift+Enter');
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((th) => window.__tessera!.settings.set('appearance', 'theme', th), theme);
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SHOTS, `reading-find-${theme}.png`) });
    }
  }

  const registries = () => page.evaluate(() => [CSS.highlights.get('reading-find')?.size ?? 0, CSS.highlights.get('reading-find-current')?.size ?? 0]);
  await input.press('Escape');
  await expect(page.locator(`${reading} .rf-bar`)).toHaveCount(0);
  expect(await registries()).toEqual([0, 0]);

  // Typing more of a common word keeps the view on the current match.
  const scroller = page.locator(`${reading} .md-reading-scroll`);
  await scroller.evaluate((el) => (el.scrollTop = 40_000));
  await page.waitForTimeout(300);
  await page.keyboard.press('ControlOrMeta+f');
  await expect(input).toBeFocused();
  // Reading view keeps rendering the sections it skipped, and scroll anchoring moves scrollTop while
  // the content stays put (thousands of pixels on a slow machine). So follow the current match on
  // screen, once its text shows the query and its place holds still.
  const matchTop = async (word: RegExp) => {
    let last = NaN;
    await expect.poll(async () => {
      const m = await page.evaluate((sel) => {
        const h = CSS.highlights.get('reading-find-current');
        const r = h ? ([...h] as Range[])[0] : undefined;
        const sc = document.querySelector(`${sel} .md-reading-scroll`)!.getBoundingClientRect();
        return r ? { text: r.toString(), top: r.getBoundingClientRect().top - sc.top } : null;
      }, reading);
      const [prev, now] = [last, m && word.test(m.text) ? m.top : NaN];
      last = now;
      return Math.abs(now - prev) < 1;
    }, { intervals: [100] }).toBe(true);
    return last;
  };
  await input.pressSequentially('ced');
  await expect(count).toHaveText(/ of /);
  const before = await matchTop(/^ced$/i);
  // Every "ced" in the note is in "cedar", so the same occurrence keeps the same number.
  const label = (await count.textContent())!;
  await input.pressSequentially('ar');
  const after = await matchTop(/^cedar$/i);
  await expect(count).toHaveText(label);
  expect(Math.abs(after - before), `current match moved from ${before.toFixed(0)} to ${after.toFixed(0)} px below the top`).toBeLessThan(100);
  await input.press('Escape');

  // Selected text fills the query box.
  await page.evaluate((sel) => {
    const p = [...document.querySelectorAll(`${sel} .md-rendered p`)].find((e) => e.textContent!.startsWith('Zephyrquill at'))!;
    const r = document.createRange();
    r.setStart(p.firstChild!, 0);
    r.setEnd(p.firstChild!, 'Zephyrquill'.length);
    getSelection()!.removeAllRanges();
    getSelection()!.addRange(r);
  }, reading);
  await page.keyboard.press('ControlOrMeta+f');
  await expect(input).toHaveValue('Zephyrquill');
  await expect(count).toHaveText(/of 3$/);

  if (SHOTS) {
    // The editor's own find bar, for comparison.
    await page.evaluate(() => window.__tessera!.commands.execute('editor:set-mode-live'));
    await page.waitForSelector('.md-view[data-mode="live"] .cm-editor');
    await expect(page.locator('.rf-bar')).toHaveCount(0);
    await page.evaluate(() => window.__tessera!.commands.execute('editor:find'));
    await page.locator('.cm-panels .sp-input[main-field]').fill('zephyrquill');
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS, 'editor-find-dark.png') });
    await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
    await page.keyboard.press('ControlOrMeta+f');
    await expect(input).toBeFocused();
  }

  // Closing the tab with the bar open removes its highlights.
  expect((await registries())[0]).toBeGreaterThan(0);
  await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.close());
  await expect(page.locator('.rf-bar')).toHaveCount(0);
  expect(await registries()).toEqual([0, 0]);
});
