import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// Writes one screenshot per built-in theme and color scheme, plus the customize settings tabs, to
// CUSTOMIZE_SCREENS_DIR (default test-results/customize) for visual review.
const DIR = process.env.CUSTOMIZE_SCREENS_DIR ?? 'test-results/customize';

const NOTE = `---
tags: [design, review]
status: draft
---
# Theme sample

A paragraph with **bold**, *italic*, ==highlight==, \`inline code\` and a [[Theme sample|wikilink]]. #tag-one

> [!note] A callout
> Callouts take the theme colors too.

## Lists and tasks

- First item
- Second item with a [link](https://example.com)
- [x] Done task
- [ ] Open task

| Name | Value |
| --- | --- |
| Alpha | 1 |
| Beta | 2 |

\`\`\`js
const answer = 42; // code block
\`\`\`
`;

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.waitForSelector('#tessera-theme', { state: 'attached' });
}

const set = (page: Page, key: string, value: string) => page.evaluate(([k, v]) => window.__tessera!.settings.set('appearance', k as 'theme', v as 'dark'), [key, value]);

test('screenshots of every built-in theme in both color schemes', async ({ app: page, isMobile }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(async (n) => {
    await window.__tessera!.vault.create('Theme sample.md', n);
    await window.__tessera!.workspace.openFile('Theme sample.md', { state: { mode: 'reading' } });
  }, NOTE);
  await page.waitForSelector('.md-reading .md-section:not(.is-empty)');
  const tag = isMobile ? 'mobile' : 'desktop';
  for (const theme of ['', 'builtin:paper', 'builtin:contrast', 'builtin:dusk']) {
    for (const scheme of ['light', 'dark']) {
      await set(page, 'theme', scheme);
      await set(page, 'themeName', theme);
      await page.waitForTimeout(250);
      await page.screenshot({ path: `${DIR}/theme-${theme.replace('builtin:', '') || 'default'}-${scheme}-${tag}.png` });
    }
  }
  expect(true).toBe(true);
});

test('screenshots of the customize settings tabs', async ({ app: page, isMobile }) => {
  await boot(page);
  const tag = isMobile ? 'mobile' : 'desktop';
  await page.evaluate(async () => {
    await window.__tessera!.fs.writeText('.tessera/themes/Ocean/theme.css', '.theme-dark { --bg-primary: #10202c; }');
    await window.__tessera!.fs.writeText('.tessera/themes/Ocean/manifest.json', JSON.stringify({ name: 'Ocean', version: '1.0.0', author: 'Ada' }));
    await window.__tessera!.fs.writeText('.obsidian/themes/Minimal/theme.css', '/* x */');
    await window.__tessera!.fs.writeText('.tessera/snippets/wide-notes.css', '.md-rendered { --line-width: 60rem; }');
    await window.__tessera!.commands.execute('themes:reload');
    await window.__tessera!.commands.execute('snippets:reload');
  });
  for (const tab of ['themes', 'snippets', 'plugins', 'obsidian-import']) {
    await page.evaluate((t) => window.__tessera!.ui.openSettings(t), tab);
    // The theme picker now lives in the Appearance tab, which has no .cz-tab wrapper.
    await page.waitForSelector('.modal-settings .settings-content-body .settings-tab');
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${DIR}/settings-${tab}-${tag}.png` });
    // The first Escape can close the one-time "Import Obsidian settings?" prompt instead of the window.
    for (let i = 0; i < 3 && (await page.locator('.modal-settings').count()) > 0; i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(150);
    }
  }
});
