// Review finding for wt/pdf-annotation. Runner: Playwright, desktop project, against a build.
import { expect, test } from './harness';
import { boot } from './skin_acceptance_support';
import { guideOptions, PDF_PATH, writePdf } from './pdf_support';

test('an embed of a small area never allocates a canvas larger than the reader cap (16M pixels)', async ({ app: page }) => {
  await boot(page, 'light');
  await writePdf(page, PDF_PATH, guideOptions(12));
  await page.evaluate(() => {
    const w = window as unknown as { __maxCanvas: number };
    w.__maxCanvas = 0;
    const proto = HTMLCanvasElement.prototype;
    const d = Object.getOwnPropertyDescriptor(proto, 'height')!;
    Object.defineProperty(proto, 'height', {
      configurable: true,
      get() {
        return d.get!.call(this);
      },
      set(v: number) {
        w.__maxCanvas = Math.max(w.__maxCanvas, this.width * v);
        d.set!.call(this, v);
      },
    });
  });
  await page.evaluate(async () => {
    const app = window.__tessera!;
    // A 20-point square, about the size of an area annotation around a figure label.
    await app.vault.create('Fieldwork/Crop.md', '# Crop\n\n![[Field guide.pdf#page=1&rect=100,100,120,120]]\n');
    await app.workspace.openFile('Fieldwork/Crop.md', { state: { mode: 'reading' } });
  });
  await expect(page.locator('.pdf-embed canvas, .pdf-embed-error').first()).toBeAttached({ timeout: 20_000 });
  const max = await page.evaluate(() => (window as unknown as { __maxCanvas: number }).__maxCanvas);
  expect(max).toBeLessThanOrEqual(16_000_000);
});
