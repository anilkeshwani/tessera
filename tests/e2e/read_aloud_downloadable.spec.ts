import type { Page } from '@playwright/test';
import type { NativeDownloadable, NativeReadAloud } from '../../src/platform/tesseraNative';
import { boot, expect, ORIGIN, test } from './panes_harness';

const NOT_FOR_THIS_MAC = 'Not for this Mac: it needs Apple silicon.';

declare global {
  interface Window {
    __downloadCalls: string[];
    /** Marks Phonon as installed and offered, as the main process does after a download. */
    __installPhonon: () => void;
  }
}

/** Boots with the web host, then exposes a read aloud bridge whose downloadable list the test controls. */
async function stubDownloadable(page: Page, empty = false) {
  await page.evaluate((empty) => {
    const sources = [
      { name: 'gradium/phonon-31m-en', url: 'https://huggingface.co/gradium/phonon-31m-en/tree/0a1604157a6c659480e779361a61f809451d0d49', files: 5, bytes: 65_062_446 },
      { name: 'gradium/phonon-voices', url: 'https://huggingface.co/gradium/phonon-voices/tree/0ee17205f254b5abc43b266c8a0f215565c352f7', files: 26, bytes: 6_436_807 },
    ];
    const pack = (over: Partial<NativeDownloadable> & { engineId: string }): NativeDownloadable => ({
      supported: true, runtime: true, complete: false, totalBytes: 0, presentBytes: 0, sources: [], ...over,
    });
    const list: NativeDownloadable[] = [
      pack({ engineId: 'kokoro', supported: false, runtime: false, reason: 'Not for this Mac: it needs Apple silicon.', totalBytes: 329_000_000 }),
      pack({ engineId: 'kitten-nano', complete: true, totalBytes: 27_700_000, presentBytes: 27_700_000 }),
      pack({ engineId: 'phonon', totalBytes: 71_499_253, sources }),
      pack({ engineId: 'kitten-mini', runtime: false, reason: 'No chosen voice lab folder can run this engine.', totalBytes: 81_500_000 }),
      pack({
        engineId: 'supertonic', totalBytes: 401_000_000 + 9_900_000, modelBytes: 401_000_000,
        sources: [{ name: 'Supertone/supertonic-3', url: 'https://huggingface.co/Supertone/supertonic-3/tree/3cadd1ee6394adea1bd021217a0e650ede09a323', files: 17, bytes: 401_000_000 }],
        runtimeParts: [
          { name: 'CPython (python-build-standalone)', version: '3.12.14', license: 'PSF-2.0', url: 'https://github.com/astral-sh/python-build-standalone/releases/download/x/cpython.tar.gz', bytes: 25_000_000, unpackedBytes: 65_000_000, installed: true, shared: true },
          { name: 'onnxruntime', version: '1.32.0', license: 'MIT', url: 'https://files.pythonhosted.org/packages/x/onnxruntime.whl', bytes: 22_500_000, unpackedBytes: 80_000_000, installed: true, shared: true },
          { name: 'numpy', version: '2.5.5', license: 'BSD-3-Clause', url: 'https://files.pythonhosted.org/packages/x/numpy.whl', bytes: 9_900_000, unpackedBytes: 30_000_000, installed: false, shared: true },
        ],
        notices: ['Audio you publish or share must be labeled as machine generated.'],
      }),
    ];
    const offered = ['kitten-nano'];
    window.__downloadCalls = [];
    window.__installPhonon = () => {
      const phonon = list.find((p) => p.engineId === 'phonon')!;
      Object.assign(phonon, { complete: true, presentBytes: phonon.totalBytes });
      offered.push('phonon');
    };
    const readAloud: Partial<NativeReadAloud> = {
      engines: async () => [...offered],
      downloadable: async () => (empty ? [] : list.map((p) => ({ ...p }))),
      download: async (id) => {
        window.__downloadCalls.push(id);
        window.__installPhonon();
      },
      cancelDownload: async () => {},
      removeFiles: async () => {},
      onProgress: () => () => {},
      setContextMenu: () => {},
      onEvent: () => () => {},
      unload: async () => {},
      cancel: () => {},
    };
    window.tesseraNative = { readAloud } as typeof window.tesseraNative;
  }, empty);
}

async function openSettings(page: Page) {
  await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'));
  await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
  await expect(page.getByRole('radiogroup', { name: 'Speech engine' })).toBeVisible();
}

test.describe('read aloud downloadable engines', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop engines');

  test('lists the neural voices, asks before a download and shows the result, with no outside request', async ({ app: page }) => {
    const outside: string[] = [];
    page.on('request', (request) => {
      const url = request.url();
      if (!url.startsWith(ORIGIN) && !/^(blob|data|about):/.test(url)) outside.push(url);
    });
    await boot(page);
    await stubDownloadable(page);
    await openSettings(page);
    const picker = page.getByRole('radiogroup', { name: 'Speech engine' });
    await expect(picker.getByText('Neural voices', { exact: true })).toBeVisible();
    const rows = picker.locator('[data-engine="phonon"], [data-engine="kitten-nano"], [data-engine="kitten-mini"], [data-engine="kokoro"]');
    await expect(rows).toHaveText([/^Phonon 31M/, /^Kitten TTS Nano/, /^Kitten TTS Mini/, /^Kokoro 82M/]);

    const phonon = picker.locator('[data-engine="phonon"]');
    await expect(phonon.getByText('Recommended', { exact: true })).toBeVisible();
    await expect(phonon).toContainText('Available · 71 MB download');
    await expect(phonon).toContainText('Gradium · WebAssembly (CPU) · Apache-2.0');
    // An engine that could run here can be picked before it is installed; one that could not cannot.
    await expect(phonon.getByRole('radio')).toBeEnabled();
    await expect(phonon.getByRole('button', { name: 'Remove' })).toHaveCount(0);
    const mini = picker.locator('[data-engine="kitten-mini"]');
    await expect(mini).toContainText('No chosen voice lab folder can run this engine.');
    await expect(mini.getByRole('radio')).toBeDisabled();
    await expect(mini.getByRole('button', { name: /Download/ })).toHaveCount(0);

    const kitten = picker.locator('[data-engine="kitten-nano"]');
    await expect(kitten).toContainText('Installed');
    await expect(kitten.getByRole('button', { name: 'Remove' })).toBeVisible();
    await expect(kitten.getByRole('button', { name: /Download/ })).toHaveCount(0);
    await expect(kitten.getByRole('radio')).toBeEnabled();

    const kokoro = picker.locator('[data-engine="kokoro"]');
    await expect(kokoro).toContainText(NOT_FOR_THIS_MAC);
    await expect(kokoro.getByRole('button', { name: /Download/ })).toHaveCount(0);
    await expect(kokoro.getByRole('radio')).toBeDisabled();

    // Cancelling the dialog downloads nothing.
    await phonon.getByRole('button', { name: 'Download', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Download Phonon 31M?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('huggingface.co/gradium/phonon-31m-en');
    await expect(dialog).toContainText('huggingface.co/gradium/phonon-voices');
    // Each source comes with its pinned revision.
    await expect(dialog.getByRole('row', { name: /gradium\/phonon-31m-en/ })).toContainText('0a1604157a6c');
    await expect(dialog.getByRole('row', { name: /gradium\/phonon-voices/ })).toContainText('0ee17205f254');
    await expect(dialog).toContainText('65 MB');
    await expect(dialog).toContainText('6 MB');
    await expect(dialog).toContainText('License: Apache-2.0');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(() => window.__downloadCalls)).toEqual([]);

    // Picking the engine asks the same question, and a refusal leaves the choice where it was.
    await phonon.getByRole('radio').click();
    await expect(dialog).toBeVisible();
    const chosenBefore = await picker.getByRole('radio', { checked: true }).count();
    expect(chosenBefore).toBe(1);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(phonon.getByRole('radio')).not.toBeChecked();
    // The engine that was chosen keeps its mark.
    await expect(picker.getByRole('radio', { checked: true })).toHaveCount(1);
    expect(await page.evaluate(() => window.__downloadCalls)).toEqual([]);
    expect(await page.evaluate(() => window.__tessera!.settings.data<{ engine?: string }>('read-aloud', {}).engine)).not.toBe('phonon');

    // One dialog, then the engine is installed and chosen.
    await phonon.getByRole('radio').click();
    await dialog.getByRole('button', { name: 'Download 71 MB' }).click();
    await expect(phonon).toContainText('Installed · 71 MB');
    await expect(phonon.getByRole('radio')).toBeChecked();
    await expect(phonon.getByRole('button', { name: 'Remove' })).toBeVisible();
    expect(await page.evaluate(() => window.__downloadCalls)).toEqual(['phonon']);
    expect(await page.evaluate(() => window.__tessera!.settings.data<{ engine?: string }>('read-aloud', {}).engine)).toBe('phonon');

    expect(outside).toEqual([]);
  });

  test('the dialog of an engine with a runtime pack names every part, its license and what is reused', async ({ app: page }) => {
    await boot(page);
    await stubDownloadable(page);
    await openSettings(page);
    const engine = page.getByRole('radiogroup', { name: 'Speech engine' }).locator('[data-engine="supertonic"]');
    await expect(engine).toContainText('Available · 411 MB download');
    await engine.getByRole('button', { name: 'Download', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Download Supertonic 3?' });
    await expect(dialog).toContainText('needs 401 MB of model files');
    await expect(dialog).toContainText('It also needs a runtime: Python and 2 packages, 10 MB to download and 175 MB on disk in all.');
    await expect(dialog).toContainText('Already installed and not fetched again: 2 of its 3 parts.');
    await expect(dialog).toContainText('This is a one-time download: other engines reuse every part fetched now.');
    await expect(dialog).toContainText('nothing in it is run to install it');
    const rows = dialog.locator('.ra-runtime-parts tbody tr');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0)).toContainText('CPython (python-build-standalone) 3.12.14');
    await expect(rows.nth(0)).toContainText('Installed');
    await expect(rows.nth(0)).toContainText('github.com');
    await expect(rows.nth(2)).toContainText('numpy 2.5.5');
    await expect(rows.nth(2)).toContainText('BSD-3-Clause');
    await expect(rows.nth(2)).toContainText('files.pythonhosted.org');
    await expect(dialog).toContainText('must be labeled as machine generated');
    await expect(dialog.getByRole('button', { name: 'Download 411 MB' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => window.__downloadCalls)).toEqual([]);
  });

  test('hides the group when no downloadable engine is listed', async ({ app: page }) => {
    await boot(page);
    await stubDownloadable(page, true);
    await openSettings(page);
    await expect(page.getByText('Neural voices', { exact: true })).toHaveCount(0);
    await expect(page.locator('[data-engine="phonon"]')).toHaveCount(0);
  });
});
