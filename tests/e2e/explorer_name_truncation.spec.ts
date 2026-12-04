import { expect, ORIGIN, test } from './harness';

// Long note names shorten in the middle at word boundaries, measured with the row's own font, under every skin.
test.use({ viewport: { width: 1440, height: 900 } });
test.beforeEach(({}, info) => test.skip(info.project.name === 'mobile', 'desktop layout'));

const NAME = 'Attacks and Security Threats of Large Language Models';

for (const [label, theme] of [['default', ''], ['editorial', 'builtin:editorial'], ['instrument', 'builtin:instrument'], ['mosaic', 'builtin:mosaic']]) {
  for (const width of [260, 390]) {
    test(`explorer names cut at words: ${label} at ${width}px`, async ({ app: page }) => {
      await page.goto(`${ORIGIN}/`);
      await page.waitForSelector('.ws-root, .start-panel', { timeout: 20_000 });
      if (await page.locator('.start-panel').count()) await page.click('[data-testid=create-demo]');
      await page.waitForSelector('.ws-root', { timeout: 20_000 });
      await page.waitForFunction(() => !!window.__tessera);
      await page.evaluate(() => window.__tessera!.metadata.ready);
      await page.evaluate((n) => window.__tessera!.vault.create(`${n}.md`, '# x'), NAME);
      await page.evaluate(({ theme, width }) => {
        const app = window.__tessera!;
        app.settings.set('appearance', 'themeName', theme);
        (app.workspace as unknown as { setSidebarWidth(side: 'left', w: number): void }).setSidebarWidth('left', width);
      }, { theme, width });
      const row = page.locator('.fx-row', { hasText: 'Attacks and' }).first();
      await page.waitForTimeout(1200);
      const m = await row.evaluate((el) => {
        const name = el.querySelector<HTMLElement>('.fx-name')!;
        const head = name.querySelector<HTMLElement>('.fx-name-head');
        const tail = name.querySelector<HTMLElement>('.fx-name-tail');
        return {
          split: !!head, headText: head?.textContent ?? name.textContent, tailText: tail?.textContent ?? '',
          clipped: head ? head.scrollWidth > head.clientWidth : name.scrollWidth > name.clientWidth,
        };
      });
      expect(m.clipped, 'the browser clips nothing: the script measured the width right').toBe(false);
      if (m.split) {
        expect(m.headText).not.toMatch(/\s$/);
        expect(m.tailText).toMatch(/^ \S/);
        expect(NAME.startsWith(m.headText!) && NAME.endsWith(m.tailText)).toBe(true);
      }
    });
  }
}
