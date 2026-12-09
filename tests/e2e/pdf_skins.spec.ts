import { mkdirSync } from 'node:fs';
import { expect, test } from './harness';
import { pickTheme, SKIN_IDS, type SkinId } from './skin_acceptance_support';
import { openGuide, selectPhrase } from './pdf_support';

// Screenshot review across skins; PDF_SHOTS names the output folder.
const SHOTS = process.env.PDF_SHOTS;
test.skip(!SHOTS, 'set PDF_SHOTS to a folder to capture screenshots');
test.setTimeout(120_000);

const SKINS: ('' | SkinId)[] = ['', ...SKIN_IDS];

for (const skin of SKINS) {
  for (const scheme of ['light', 'dark'] as const) {
    const name = `${skin || 'vanilla'}-${scheme}`;
    test(`PDF reader in ${name}`, async ({ app: page }) => {
      mkdirSync(SHOTS!, { recursive: true });
      await openGuide(page, { scheme });
      if (skin) await pickTheme(page, `builtin:${skin}`);
      await page.evaluate(() => window.__tessera!.workspace.openFile('Fieldwork/Field guide.pdf'));
      await expect(page.locator('.pdf-page.is-drawn').first()).toBeVisible();
      // A few annotations in different colors and styles.
      for (const [phrase, key] of [
        ['Tessera reads this synthetic document.', 'h'],
        ['forest eye result lot interest window issue story', '3'],
      ] as const) {
        await selectPhrase(page, 1, phrase);
        await expect(page.locator('.pdf-sel-pop')).toBeVisible();
        await page.keyboard.press(key);
      }
      await selectPhrase(page, 1, 'Month season careful power night area harbor');
      await expect(page.locator('.pdf-sel-pop')).toBeVisible();
      await page.keyboard.press('u');
      await expect(page.locator('.pdf-mark.is-underline').first()).toBeVisible();
      await page.getByRole('button', { name: 'Annotations', exact: true }).click().catch(() => undefined);
      await expect(page.locator('.pdf-side-right')).toBeVisible();
      await page.getByRole('button', { name: 'Pages and outline' }).click();
      await expect(page.locator('.pdf-thumb canvas').first()).toBeAttached({ timeout: 10_000 });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/${name}-reader.png` });

      // Selection popover.
      await selectPhrase(page, 1, 'Side hand teacher record line party research');
      await expect(page.locator('.pdf-sel-pop')).toBeVisible();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/${name}-selection.png` });
      await page.keyboard.press('Escape');

      // Annotation popover with a note.
      await page.locator('.pdf-ann-row:not(.is-readonly)').first().click();
      const pop = page.locator('.pdf-ann-pop');
      await expect(pop).toBeVisible();
      await pop.locator('.pdf-pop-note').fill('Check against the survey table on page 4.');
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/${name}-popover.png` });
      await page.keyboard.press('Escape');

      // Find bar with highlighted matches.
      await page.locator('.pdf-scroll').focus();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
      await page.locator('.pdf-find-input').fill('morning');
      await expect(page.locator('.pdf-find-count')).toContainText(' of ');
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${SHOTS}/${name}-find.png` });
      await page.keyboard.press('Escape');

      if (scheme === 'dark') {
        await page.locator('.pdf-scroll').focus();
        const dark = await page.locator('.pdf-view').evaluate((el) => el.classList.contains('is-dark-pages'));
        if (!dark) await page.keyboard.press('d');
        await expect(page.locator('.pdf-view.is-dark-pages')).toBeVisible();
        await page.waitForTimeout(600);
        await page.screenshot({ path: `${SHOTS}/${name}-darkpages.png` });
      }
    });
  }
}
