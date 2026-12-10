import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

// CodeMirror draws selection bands from the content box edge plus the first line's padding, so a
// layout that pads .cm-content (or shifts it with a transform) pulls the bands out of the text column.

test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(({}, info) => test.skip(info.project.name === 'mobile', 'desktop layout'));

const NOTE = `# Tide notes

## Method

- First [[Other note]] and a [link](https://example.com) here
- Second item with **bold** text
  - nested item

Some text with a [[Other note]] link.

Short paragraph one.

Short paragraph two.
`;

async function boot(page: Page): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(() => window.__tessera!.metadata.ready);
  await page.evaluate(async (n) => {
    await window.__tessera!.vault.create('Tide notes.md', n);
    window.__tessera!.workspace.toggleSidebar('right', false);
  }, NOTE);
}

const CASES: [string, string, Record<string, string>][] = [
  ['default', '', {}],
  ['editorial', 'builtin:editorial', {}],
  ['instrument', 'builtin:instrument', {}],
  ['mosaic', 'builtin:mosaic', {}],
  ['margin notes alone', '', { margin: 'notes' }],
  ['recede alone', '', { recede: 'on' }],
];

for (const [label, theme, layout] of CASES) {
  test(`selection bands start at the text column: ${label}`, async ({ app: page }) => {
    await boot(page);
    await page.evaluate(({ theme, layout }) => {
      const s = window.__tessera!.settings;
      s.set('appearance', 'themeName', theme);
      s.set('appearance', 'theme', 'dark');
      s.set('appearance', 'layout', { margin: 'off', recede: 'off', ...layout } as never);
    }, { theme, layout });
    await page.waitForTimeout(1200);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tide notes.md', { state: { mode: 'live' } }));
    await page.waitForSelector('.md-view[data-mode="live"] .cm-content');
    await page.locator('.cm-line', { hasText: 'Short paragraph one' }).click();
    await page.keyboard.press('Home');
    // Select to the end of the note with the platform's own chord.
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    await page.keyboard.press(mac ? 'Meta+Shift+ArrowDown' : 'Control+Shift+End');
    await expect(page.locator('.cm-selectionBackground').first()).toBeVisible();
    await page.waitForTimeout(300);
    const { textLeft, lefts } = await page.evaluate(() => {
      const line = [...document.querySelectorAll<HTMLElement>('.md-view .cm-line')].find((l) => l.textContent?.includes('Short paragraph one'))!;
      const textLeft = line.getBoundingClientRect().left + parseFloat(getComputedStyle(line).paddingLeft);
      return { textLeft, lefts: [...document.querySelectorAll('.cm-selectionBackground')].map((e) => e.getBoundingClientRect().left) };
    });
    expect(lefts.length).toBeGreaterThan(1);
    for (const left of lefts) expect(left).toBeGreaterThanOrEqual(textLeft - 2);
  });
}
