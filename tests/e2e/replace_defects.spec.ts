import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed } from './panes_harness';
import { test } from './harness';
import { pickTheme } from './skin_acceptance_support';
import { isMobile } from './qa_helpers';

async function start(page: Page, files: Record<string, string>, query = 'otter path:Review') {
  await boot(page);
  await seed(page, files);
  await reveal(page, 'search');
  await page.getByRole('textbox', { name: 'Search query', exact: true }).fill(query);
  await page.locator('[data-testid=replace-toggle]').click();
  await page.locator('[data-testid=replace-input]').fill('seal');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
}

const read = (page: Page, path: string) => page.evaluate((p) => window.__tessera!.vault.read(p), path);

test('closing replace cancels later batches and keeps completed writes undoable', async ({ app: page }) => {
  const files = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`Review/Note ${i}.md`, 'otter']));
  await start(page, files);
  await expect(page.locator('[data-testid=replace-summary]')).toHaveText('24 matches in 24 notes');
  await page.evaluate(() => {
    const w = window as unknown as { paused: boolean; release: () => void; restore: () => void };
    const fs = window.__tessera!.vault.fs;
    const original = fs.readText.bind(fs);
    const gate = new Promise<void>((resolve) => { w.release = resolve; });
    fs.readText = async (path) => {
      if (path.startsWith('Review/')) { w.paused = true; await gate; }
      return original(path);
    };
    w.restore = () => { fs.readText = original; };
  });
  await page.locator('[data-testid=replace-all]').click();
  await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
  await page.waitForFunction(() => (window as unknown as { paused: boolean }).paused);
  await page.locator('[data-testid=replace-toggle]').click();
  await expect(page.locator('.rp')).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { release: () => void }).release());
  await page.locator('[data-testid=replace-toggle]').click();
  await expect(page.locator('[data-testid=replace-banner]')).toContainText('Stopped after 8 notes of 24');
  await page.evaluate(() => (window as unknown as { restore: () => void }).restore());
  const written = await page.evaluate(async (paths) => {
    const texts = await Promise.all(paths.map((p) => window.__tessera!.vault.read(p)));
    return texts.filter((t) => t === 'seal').length;
  }, Object.keys(files));
  expect(written).toBe(8);
  await page.getByRole('button', { name: 'Undo replace', exact: true }).click();
  await expect.poll(() => page.evaluate(async (paths) => {
    const texts = await Promise.all(paths.map((p) => window.__tessera!.vault.read(p)));
    return texts.every((t) => t === 'otter');
  }, Object.keys(files))).toBe(true);
});

test('failed regex workers show a message and word replace still works', async ({ app: page, context }) => {
  await context.route('**/regexScan.worker-*.js', (route) => route.abort());
  await start(page, { 'Review/Survey.md': 'otter' }, '/otter/ path:Review');
  await expect(page.getByText(/Regular expression replace is unavailable/)).toBeVisible();
  await expect(page.locator('[data-testid=replace-all]')).toBeDisabled();
  await page.getByRole('textbox', { name: 'Search query', exact: true }).fill('otter path:Review');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.locator('[data-testid=replace-summary]')).toHaveText('1 match in 1 note');
  await page.locator('[data-testid=replace-match]').click();
  await expect.poll(() => read(page, 'Review/Survey.md')).toBe('seal');
});

test('replace terminates a regex worker that exceeds its production budget', async ({ app: page }) => {
  // Search needs only its first few hits; replace scans the whole note in its disposable worker.
  const slow = `${'x '.repeat(60)}${'a'.repeat(36)}!\n`;
  await start(page, { 'Review/Slow.md': slow, 'Review/Fast.md': 'x x' }, '/x|(a+)+$/ path:Review');
  await expect(page.locator('[data-testid=replace-left-out]')).toContainText('the regular expression took too long on (Slow)', { timeout: 15_000 });
  await expect(page.locator('[data-testid=replace-summary]')).toHaveText('2 matches in 1 note');
  await page.locator('[data-testid=replace-input]').fill('seal');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await page.locator('[data-testid=replace-all]').click();
  await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
  await expect.poll(() => read(page, 'Review/Fast.md')).toBe('seal seal');
  expect(await read(page, 'Review/Slow.md')).toBe(slow);
});

test('preview protects compact YAML keys and continued or angle-bracket link targets', async ({ app: page }) => {
  const original = '---\nobj: {"otter":1}\n?\n  otter\n: river\n---\n[ref]:\n  otter.md\n[go](<foo)otter.md>)\notter\n';
  await start(page, { 'Review/Survey.md': original });
  await expect(page.locator('[data-testid=replace-summary]')).toHaveText('1 match in 1 note');
  await expect(page.locator('[data-testid=replace-left-out]')).toContainText('2 property names');
  await expect(page.locator('[data-testid=replace-left-out]')).toContainText('2 in link targets');
  await page.locator('[data-testid=replace-match]').click();
  await expect.poll(() => read(page, 'Review/Survey.md')).toBe(original.slice(0, -6) + 'seal\n');
});

test('undo restores CRLF after saving, closing and reopening a note whose lines were joined', async ({ app: page }) => {
  const path = 'Review/Crlf.md';
  const original = 'otter\r\nkelp';
  await start(page, { [path]: original }, '/otter|\\nkelp/ path:Review');
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p, { state: { mode: 'source' } }), path);
  await expect(page.locator('.cm-content').first()).toContainText('otter');
  // Opening a note closes the phone drawer that holds the search pane.
  if (await isMobile(page)) await reveal(page, 'search');
  await page.locator('[data-testid=replace-input]').fill('');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(page.locator('[data-testid=replace-summary]')).toHaveText('2 matches in 1 note');
  await page.locator('[data-testid=replace-all]').click();
  await page.locator('.modal-dialog button', { hasText: 'Replace all' }).click();
  await expect.poll(() => read(page, path)).toBe('');
  await page.evaluate((p) => {
    const app = window.__tessera!;
    for (const leaf of app.workspace.leavesForFile(p)) app.workspace.closeLeaf(leaf);
  }, path);
  await expect(page.locator('.cm-content')).toHaveCount(0);
  await page.evaluate((p) => window.__tessera!.workspace.openFile(p, { state: { mode: 'source' } }), path);
  await expect(page.locator('.cm-content')).toBeVisible();
  if (await isMobile(page)) await reveal(page, 'search');
  await page.getByRole('button', { name: 'Undo replace', exact: true }).click();
  await expect.poll(() => read(page, path)).toBe(original);
});

test('skipped notes stay virtualized, readable and keyboard reachable across themes', async ({ app: page }) => {
  test.setTimeout(90_000);
  const files = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`Review/Long ${i}.md`, `otter ${'a'.repeat(2048)}`]));
  await start(page, files, '/otter/ path:Review');
  await expect(page.getByTestId('replace-summary')).toHaveText('Nothing to replace');
  const notice = page.locator('[data-testid=search-regex-skipped]');
  await expect(notice).toContainText('left out 80 notes');
  const summary = notice.locator('summary');
  await summary.focus();
  await page.keyboard.press('Enter');
  const list = notice.locator('[role=list]');
  await expect(list).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(list).toBeFocused();
  await page.keyboard.press('End');
  await expect.poll(() => list.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  expect(await notice.locator('[role=listitem]').count()).toBeLessThan(30);
  for (const skin of ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const) {
    await pickTheme(page, skin);
    for (const scheme of ['light', 'dark'] as const) {
      await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
      await expect(page.locator('html')).toHaveClass(new RegExp(`theme-${scheme}`));
      const ratio = await notice.evaluate((root) => {
        const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
        const rgba = (color: string) => {
          ctx.clearRect(0, 0, 1, 1);
          ctx.fillStyle = color;
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
          return [r, g, b, a / 255];
        };
        const blend = (f: number[], b: number[]) => [0, 1, 2].map((i) => f[i] * f[3] + b[i] * (1 - f[3]));
        const layers: number[][] = [];
        for (let el: Element | null = root; el; el = el.parentElement) layers.push(rgba(getComputedStyle(el).backgroundColor));
        const bg = layers.reverse().reduce((b, f) => blend(f, b), [255, 255, 255]);
        const fg = blend(rgba(getComputedStyle(root).color), bg);
        const lum = (c: number[]) => {
          const [r, g, b] = c.map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
          return r * 0.2126 + g * 0.7152 + b * 0.0722;
        };
        const [hi, lo] = [lum(bg), lum(fg)].sort((a, b) => b - a);
        return (hi + 0.05) / (lo + 0.05);
      });
      expect(ratio, `${skin || 'default'} ${scheme}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});
