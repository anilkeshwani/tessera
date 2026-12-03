import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
}

const note = (fm: string, body = 'Body text.') => `---\n${fm}\n---\n\n${body}\n`;

test('cssclasses reach .md-view in every mode and update live', async ({ app: page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate((c) => window.__tessera!.vault.create('wiring-css.md', c), note('cssclasses:\n  - wide\n  - cards'));
  for (const mode of ['source', 'live', 'reading']) {
    await page.evaluate((m) => window.__tessera!.workspace.openFile('wiring-css.md', { state: { mode: m } }), mode);
    const view = page.locator('.md-view[data-mode="' + mode + '"]');
    await expect(view).toHaveClass(/\bwide\b/, { timeout: 10_000 });
    await expect(view).toHaveClass(/\bcards\b/);
  }
  await page.evaluate((c) => window.__tessera!.vault.modify('wiring-css.md', c), note('cssclasses: solo'));
  const view = page.locator('.md-view[data-mode="reading"]');
  await expect(view).toHaveClass(/\bsolo\b/, { timeout: 10_000 });
  await expect(view).not.toHaveClass(/\bwide\b/);
  await expect(view).not.toHaveClass(/\bcards\b/);
});

test('mermaid diagrams follow the theme', async ({ app: page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'light'));
  await page.evaluate((c) => window.__tessera!.vault.create('wiring-mermaid.md', c), note('title: m', '```mermaid\ngraph TD\n  A[Start] --> B[End]\n```'));
  await page.evaluate(() => window.__tessera!.workspace.openFile('wiring-mermaid.md', { state: { mode: 'reading' } }));
  const svg = page.locator('.md-mermaid.is-rendered svg').first();
  await expect(svg).toBeAttached({ timeout: 15_000 });
  const before = await page.locator('.md-mermaid.is-rendered').first().innerHTML();
  await page.evaluate(() => window.__tessera!.settings.set('appearance', 'theme', 'dark'));
  await expect(page.locator('html')).toHaveClass(/theme-dark/);
  await expect.poll(async () => page.locator('.md-mermaid.is-rendered').first().innerHTML(), { timeout: 15_000 }).not.toBe(before);
  const dark = await page.locator('.md-mermaid.is-rendered').first().innerHTML();
  expect(dark).toContain('#dcdde1');
});
