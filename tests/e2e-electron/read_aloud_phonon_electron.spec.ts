import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, ROOT, tempDir, waitForWorkspace } from './electron_harness';

// Phonon in the desktop app, with no voice lab folder: the list in settings, the route that serves
// model files, the WebAssembly runtime under the app's content security policy and, when a local
// copy of the model exists, a note read from it. Nothing here downloads a model: the copy is a
// folder the app's own download left (it holds verified.json), named by TESSERA_PHONON_MODELS or
// placed at tests/fixtures/readAloud/phonon-models, which Git ignores.

const NOTE = '# Northlight briefing\n\nNorthlight shipped version two of its mapping tool in March. Revenue grew in the third quarter.\n\nClosing remarks follow here.\n';
const LOCAL = join(ROOT, 'tests/fixtures/readAloud/phonon-models');
const MODELS = process.env.TESSERA_PHONON_MODELS || (existsSync(LOCAL) ? LOCAL : '');
const HAVE_MODELS = !!MODELS && existsSync(join(MODELS, 'verified.json')) && existsSync(join(MODELS, 'phonon-31m-en', 'model.q8.gguf'));

test.beforeAll(() => buildApp());

async function launch(root: string): Promise<{ app: ElectronApplication; page: Page; requests: string[] }> {
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '.tessera'), { recursive: true });
  writeFileSync(join(vault, 'Briefing.md'), NOTE);
  const app = await electron.launch({
    args: [process.env.TESSERA_ELECTRON_ENTRY ?? ROOT, `--user-data-dir=${join(root, 'user-data')}`],
    env: { ...process.env, TESSERA_TEST_VAULT: vault },
    timeout: 60_000,
  });
  const requests: string[] = [];
  // Every request any window or worker makes over the network; the app serves itself over app: and vault:.
  app.context().on('request', (r) => {
    if (/^(https?|wss?):/.test(r.url())) requests.push(r.url());
  });
  const page = await app.firstWindow();
  await waitForWorkspace(page);
  await page.evaluate(() => window.__tessera!.workspace.openFile('Briefing.md'));
  await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 30_000 });
  return { app, page, requests };
}

test('lists Phonon with no lab folder, serves no file before a download and starts the runtime under the app\'s policy', async () => {
  test.setTimeout(180_000);
  const { app, page, requests } = await launch(tempDir('phonon'));
  try {
    const packs = await page.evaluate(() => window.tesseraNative!.readAloud!.downloadable!());
    expect(packs.map((p) => p.engineId).sort()).toEqual(['kitten-mini', 'kitten-nano', 'kokoro', 'neutts-mini', 'phonon', 'pocket', 'supertonic']);
    const phonon = packs.find((p) => p.engineId === 'phonon')!;
    expect(phonon).toMatchObject({ supported: true, runtime: true, complete: false, totalBytes: 71_499_253, presentBytes: 0 });
    expect(phonon.reason).toBeUndefined();
    expect(phonon.sources.map((s) => [s.name, s.files])).toEqual([['gradium/phonon-31m-en', 5], ['gradium/phonon-voices', 26]]);
    // The other engines need a runtime this Mac does not have yet, except NeuTTS, which has its own helper.
    for (const p of packs) if (p.engineId !== 'phonon' && p.engineId !== 'neutts-mini') expect(p.runtime, p.engineId).toBe(false);
    expect(await page.evaluate(() => window.tesseraNative!.readAloud!.engines())).toEqual([]);

    await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
    const picker = page.getByRole('radiogroup', { name: 'Speech engine' });
    await expect(picker.getByText('Neural voices', { exact: true })).toBeVisible();
    const row = picker.locator('[data-engine="phonon"]');
    await expect(row.getByText('Recommended', { exact: true })).toBeVisible();
    await expect(row).toContainText('Available · 71 MB download');
    await expect(row.getByRole('radio')).toBeEnabled();
    // Choosing it asks first; nothing is fetched when the answer is no.
    await row.getByRole('radio').click();
    const dialog = page.getByRole('dialog', { name: 'Download Phonon 31M?' });
    await expect(dialog).toContainText('huggingface.co/gradium/phonon-31m-en');
    await expect(dialog).toContainText('0a1604157a6c');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(row.getByRole('radio')).not.toBeChecked();
    await expect(picker.getByRole('radio', { checked: true })).toHaveCount(1);
    await page.keyboard.press('Escape');

    const refused = await page.evaluate(async () => {
      const status = async (path: string) => (await fetch(`${location.origin}/read-aloud-model/phonon/${path}`)).status;
      return [await status('phonon-31m-en/model.q8.gguf'), await status('phonon-voices/voices.jsonl')];
    });
    expect(refused).toEqual([404, 404]);
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);

    // The package is plain files in the app's own folder. Loading a model that is not installed
    // fails at the first model file, after the worker started and compiled the WebAssembly module.
    const dir = readdirSync(join(ROOT, 'dist/assets/lazy')).find((name) => name.startsWith('phonon-tts-'));
    expect(dir).toBeTruthy();
    expect(existsSync(join(ROOT, 'dist/assets/lazy', dir!, 'wasm-threads'))).toBe(false);
    const started = await page.evaluate(async (dir) => {
      const route = `${location.origin}/read-aloud-model/phonon/phonon-31m-en/`;
      try {
        const { PhononTTS } = (await import(`${location.origin}/assets/lazy/${dir}/index.js`)) as typeof import('phonon-tts');
        await PhononTTS.load({
          lang: 'en', quant: 'q8', cache: false, threads: 1, device: 'cpu',
          model: { weights: { q8: `${route}model.q8.gguf` }, tokenizer: `${route}tokenizer.json`, config: `${route}config.json`, voices: {} },
        });
        return 'loaded';
      } catch (err) {
        return (err as Error).message;
      }
    }, dir!);
    // The worker ran and asked the model route, which has nothing yet.
    expect(started).toMatch(/failed to fetch .*\/read-aloud-model\/phonon\/phonon-31m-en\/.* HTTP 404/);
    expect(requests).toEqual([]);
  } finally {
    await app.close();
  }
});

test('reads a note with an installed Phonon and makes no network request', async () => {
  test.skip(!HAVE_MODELS, 'needs a local copy of Phonon\'s downloaded files (TESSERA_PHONON_MODELS or tests/fixtures/readAloud/phonon-models); the tests never download models');
  test.setTimeout(240_000);
  const root = tempDir('phonon-read');
  cpSync(MODELS, join(root, 'user-data', 'read-aloud', 'models', 'phonon'), { recursive: true });
  const { app, page, requests } = await launch(root);
  try {
    await page.evaluate(() => {
      const w = window as unknown as { __played: { seconds: number; rms: number }[] };
      w.__played = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        const data = this.buffer?.getChannelData(0);
        if (data) {
          let energy = 0;
          for (let i = 0; i < data.length; i++) energy += data[i] * data[i];
          w.__played.push({ seconds: data.length / this.buffer!.sampleRate, rms: Math.sqrt(energy / Math.max(1, data.length)) });
        }
        return start.apply(this, args);
      };
    });
    const packs = await page.evaluate(() => window.tesseraNative!.readAloud!.downloadable!());
    expect(packs.find((p) => p.engineId === 'phonon')).toMatchObject({ complete: true, runtime: true, presentBytes: 71_499_253 });
    expect(await page.evaluate(() => window.tesseraNative!.readAloud!.engines())).toEqual(['phonon']);
    const served = await page.evaluate(async () => {
      const res = await fetch(`${location.origin}/read-aloud-model/phonon/phonon-31m-en/config.json`);
      return { status: res.status, length: res.headers.get('content-length'), json: typeof (await res.json()) };
    });
    expect(served).toEqual({ status: 200, length: '4634', json: 'object' });
    // The folder holds more than model files; only declared ones are served.
    const refused = await page.evaluate(async () => {
      const status = async (path: string) => (await fetch(`${location.origin}/read-aloud-model/phonon/${path}`)).status;
      return [await status('verified.json'), await status('phonon-31m-en/LICENSE.txt'), await status('phonon-31m-en/%2e%2e/verified.json')];
    });
    expect(refused).toEqual([404, 404, 404]);

    // A user who never chose an engine gets the installed recommended one.
    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:read-note'));
    const player = page.locator('.ra-player');
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 90_000 });
    await expect(player.locator('.ra-voice')).toHaveAttribute('title', 'Phonon 31M: Hadley');
    const played = () => page.evaluate(() => (window as unknown as { __played: { seconds: number; rms: number }[] }).__played);
    await expect.poll(async () => (await played()).reduce((n, p) => n + p.seconds, 0), { timeout: 90_000 }).toBeGreaterThan(3);
    expect(Math.max(...(await played()).map((p) => p.rms))).toBeGreaterThan(0.01);
    await expect(page.locator('.ra-count')).not.toHaveText('1/4', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Next sentence' }).click();
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Stop reading' }).click();
    await expect(player).toHaveCount(0);
    expect(await page.evaluate(() => window.__tessera!.settings.data<{ engine?: string }>('read-aloud', {}).engine)).toBe('phonon');
    expect(requests).toEqual([]);
  } finally {
    await app.close();
  }
});
