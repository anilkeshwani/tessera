import type { Page } from '@playwright/test';
import { expect, ORIGIN, test } from './harness';

const NOTE = `# Packing

- Tent and pegs
1. Stove
- [ ] Buy gas
  - nested rope

Plain paragraph here.

\`\`\`js
const tide = "high water";
\`\`\`

Run \`tide --now\` twice.
`;

async function boot(page: Page, mode: 'live' | 'source'): Promise<void> {
  await page.goto(`${ORIGIN}/`);
  await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
  if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
  await page.waitForSelector('.ws-root', { timeout: 20_000 });
  await page.waitForFunction(() => !!window.__tessera);
  await page.evaluate(async ([n, mode]) => {
    await window.__tessera!.vault.create('Packing.md', n);
    await window.__tessera!.workspace.openFile('Packing.md', { state: { mode } });
  }, [NOTE, mode] as const);
  await page.waitForSelector(`.md-view[data-mode="${mode}"] .cm-content`);
}

const selection = (page: Page) => page.evaluate(() => {
  const r = window.__tessera!.workspace.activeEditor()!.cm.state.selection.main;
  return [r.anchor, r.head];
});
/** Puts the cursor at the end of the line that holds `text`. */
async function cursorAtEndOf(page: Page, text: string): Promise<void> {
  await page.evaluate((offset) => {
    const cm = window.__tessera!.workspace.activeEditor()!.cm;
    cm.focus();
    cm.dispatch({ selection: { anchor: offset } });
  }, NOTE.indexOf(text) + text.length);
}

for (const mode of ['live', 'source'] as const) {
  test(`line start in a list item stops after the marker (${mode})`, async ({ app: page }) => {
    await boot(page, mode);
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    const keys = mac ? ['Home', 'Meta+ArrowLeft'] : ['Home'];
    const cases: [text: string, markerLength: number][] = [['Tent and pegs', 2], ['Stove', 3], ['Buy gas', 6], ['nested rope', 4]];
    for (const key of keys) {
      for (const [text, marker] of cases) {
        const start = NOTE.indexOf(text);
        const end = start + text.length;
        await cursorAtEndOf(page, text);
        await page.keyboard.press(key);
        expect(await selection(page), `${key} on "${text}"`).toEqual([start, start]);
        // A second press goes on to the line start, and a third comes back.
        await page.keyboard.press(key);
        expect(await selection(page)).toEqual([start - marker, start - marker]);
        await page.keyboard.press(key);
        expect(await selection(page)).toEqual([start, start]);
        await cursorAtEndOf(page, text);
        await page.keyboard.press(`Shift+${key}`);
        expect(await selection(page), `Shift+${key} on "${text}"`).toEqual([end, start]);
      }
    }
    // A line that is not a list item keeps the plain line start.
    const plain = NOTE.indexOf('Plain paragraph');
    await cursorAtEndOf(page, 'Plain paragraph here.');
    await page.keyboard.press('Home');
    expect(await selection(page)).toEqual([plain, plain]);
  });

  test(`selected text inside a code block shows the selection color (${mode})`, async ({ app: page }) => {
    await boot(page, mode);
    const text = 'const tide = "high water";';
    await cursorAtEndOf(page, text);
    await page.keyboard.press('Shift+Home');
    expect(await selection(page)).toEqual([NOTE.indexOf(text) + text.length, NOTE.indexOf(text)]);
    const colors = await page.evaluate(() => {
      const alpha = (c: string) => (c === 'transparent' ? 0 : Number(/rgba?\([^)]*?(?:[,/]\s*([\d.]+))?\)$/.exec(c)?.[1] ?? 1));
      const code = [...document.querySelectorAll<HTMLElement>('.md-view .cm-line.lp-code-line')].find((l) => l.textContent?.includes('const tide'))!;
      const plain = [...document.querySelectorAll<HTMLElement>('.md-view .cm-line')].find((l) => l.textContent?.includes('Plain paragraph'))!;
      const token = code.querySelector('span') ?? code;
      return {
        lineBackground: alpha(getComputedStyle(code).backgroundColor),
        line: alpha(getComputedStyle(code, '::selection').backgroundColor),
        token: alpha(getComputedStyle(token, '::selection').backgroundColor),
        plain: alpha(getComputedStyle(plain, '::selection').backgroundColor),
      };
    });
    // The code line paints over the drawn selection layer, so its own text selection has to show.
    expect(colors.lineBackground).toBeGreaterThan(0);
    expect(colors.line).toBeGreaterThan(0);
    expect(colors.token).toBeGreaterThan(0);
    // Other lines keep the native selection hidden: the drawn layer shows through them.
    expect(colors.plain).toBe(0);
  });

  test(`selected inline code shows the selection color (${mode})`, async ({ app: page }) => {
    await boot(page, mode);
    await cursorAtEndOf(page, 'twice.');
    await page.keyboard.press('Shift+Home');
    const colors = await page.evaluate(() => {
      const alpha = (c: string) => (c === 'transparent' ? 0 : Number(/rgba?\([^)]*?(?:[,/]\s*([\d.]+))?\)$/.exec(c)?.[1] ?? 1));
      const line = [...document.querySelectorAll<HTMLElement>('.md-view .cm-line')].find((l) => l.textContent?.includes('twice.'))!;
      const code = [...line.querySelectorAll<HTMLElement>('span')].find((s) => s.textContent?.includes('tide --now') && alpha(getComputedStyle(s).backgroundColor) > 0);
      return { painted: !!code, code: code ? alpha(getComputedStyle(code, '::selection').backgroundColor) : 0 };
    });
    // Inline code paints its own background in live preview only, which hides the drawn selection.
    expect(colors.painted).toBe(mode === 'live');
    if (colors.painted) expect(colors.code).toBeGreaterThan(0);
  });
}
