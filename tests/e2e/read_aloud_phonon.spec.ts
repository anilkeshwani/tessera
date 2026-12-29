import type { BrowserContext, Page } from '@playwright/test';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, normalize, sep } from 'node:path';
import type { NativeDownloadable, NativeReadAloud } from '../../src/platform/tesseraNative';
import { boot, expect, ORIGIN, seed, test } from './panes_harness';

// Phonon on WebAssembly, in the built app. The specs that speak need the model files, which the
// repository does not hold and CI never downloads: point TESSERA_PHONON_MODELS at a folder with
// `phonon-31m-en/` and `phonon-voices/` as the app's download leaves them. Headless Chromium plays
// to a null audio sink, so these specs check samples, timing and requests, never sound.

const MODELS = process.env.TESSERA_PHONON_MODELS ?? '';
const HAVE_MODELS = !!MODELS && existsSync(join(MODELS, 'phonon-31m-en', 'model.q8.gguf')) && existsSync(join(MODELS, 'phonon-voices', 'voices.jsonl'));
const NEEDS_MODELS = 'needs Phonon\'s model files: set TESSERA_PHONON_MODELS to a folder holding phonon-31m-en/ and phonon-voices/ (CI does not download models)';

const DIST = process.env.TESSERA_DIST ?? join(process.cwd(), 'dist');
const PACKAGE_DIR = existsSync(join(DIST, 'assets', 'lazy')) ? readdirSync(join(DIST, 'assets', 'lazy')).find((name) => name.startsWith('phonon-tts-')) : undefined;
const ROUTE = '/read-aloud-model/phonon/';

const NOTE = 'Briefing.md';
const SHORT = 'Northlight shipped version two of its mapping tool in March.';
const LONG = 'The quarterly review covered three topics, hiring, the data migration and the budget for next year, and it ended with a long discussion about which of the two warehouse sites should get the new sorting line first.';
const TEXT = ['# Northlight Robotics', '', `${SHORT} ${LONG}`, '', 'Closing remarks follow here.', ''].join('\n');

declare global {
  interface Window {
    __downloadCalls: string[];
    __played: { at: number; seconds: number; rms: number }[];
  }
}

/** Every request the page and its workers make, in order, with the time each started. */
function recordRequests(context: BrowserContext): string[] & { times: number[] } {
  const seen = Object.assign([] as string[], { times: [] as number[] });
  context.on('request', (request) => {
    seen.push(request.url());
    seen.times.push(Date.now());
  });
  return seen;
}

/** Waits until the app's own after-startup loading has gone quiet. */
async function settle(page: Page, seen: { times: number[] }) {
  await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 15_000 });
  await expect.poll(() => Date.now() - (seen.times.at(-1) ?? 0), { timeout: 30_000 }).toBeGreaterThan(1500);
}

const outside = (urls: string[]) => urls.filter((url) => !url.startsWith(`${ORIGIN}/`) && !/^(blob|data|about):/.test(url));
const ofPackage = (urls: string[]) => urls.filter((url) => url.includes('/phonon-tts-'));

/** Serves the installed model files as the desktop app's main process does: declared paths only, with their length. */
async function serveModels(page: Page) {
  const root = normalize(MODELS + sep);
  await page.route(`${ORIGIN}${ROUTE}**`, async (route) => {
    const file = normalize(join(root, decodeURIComponent(new URL(route.request().url()).pathname.slice(ROUTE.length))));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) return route.fulfill({ status: 404, body: 'not found' });
    await route.fulfill({ body: readFileSync(file), contentType: 'application/octet-stream' });
  });
}

/** A read aloud bridge that lists Phonon as not installed and installs it on `download`, as the main process would. */
async function stubBridge(page: Page) {
  await page.evaluate(() => {
    const sources = [
      { name: 'gradium/phonon-31m-en', url: 'https://huggingface.co/gradium/phonon-31m-en/tree/0a1604157a6c659480e779361a61f809451d0d49', revision: '0a1604157a6c659480e779361a61f809451d0d49', files: 5, bytes: 65_062_446 },
      { name: 'gradium/phonon-voices', url: 'https://huggingface.co/gradium/phonon-voices/tree/0ee17205f254b5abc43b266c8a0f215565c352f7', revision: '0ee17205f254b5abc43b266c8a0f215565c352f7', files: 26, bytes: 6_436_807 },
    ];
    const phonon: NativeDownloadable = { engineId: 'phonon', supported: true, runtime: true, complete: false, totalBytes: 71_499_253, presentBytes: 0, sources };
    const offered: string[] = [];
    window.__downloadCalls = [];
    const readAloud: Partial<NativeReadAloud> = {
      engines: async () => [...offered],
      downloadable: async () => [{ ...phonon }],
      download: async (id) => {
        window.__downloadCalls.push(id);
        Object.assign(phonon, { complete: true, presentBytes: phonon.totalBytes });
        offered.push('phonon');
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
  });
}

async function openSettings(page: Page) {
  await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 15_000 });
  await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
  await expect(page.getByRole('radiogroup', { name: 'Speech engine' })).toBeVisible();
}

const savedEngine = (page: Page) => page.evaluate(() => window.__tessera!.settings.data<{ engine?: string }>('read-aloud', {}).engine);

test.describe('read aloud with Phonon on WebAssembly', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop engine');

  test('ships the runtime as lazy files that nothing requests before the engine is used', async ({ app: page, context }) => {
    expect(PACKAGE_DIR, 'the build copies the phonon-tts package').toMatch(/^phonon-tts-\d+\.\d+\.\d+$/);
    const dir = join(DIST, 'assets', 'lazy', PACKAGE_DIR!);
    for (const file of ['index.js', 'worker.js', 'wasm/phonon_tts.js', 'wasm/phonon_tts_bg.wasm', 'LICENSE-MIT', 'LICENSE-APACHE', 'THIRD_PARTY_LICENSES.md']) expect(existsSync(join(dir, file)), file).toBe(true);
    // Threads need a cross-origin isolated page, which the app is not: that build stays out.
    expect(existsSync(join(dir, 'wasm-threads'))).toBe(false);

    const seen = recordRequests(context);
    await boot(page);
    await seed(page, { [NOTE]: TEXT });
    await stubBridge(page);
    await openSettings(page);
    const phonon = page.locator('[data-engine="phonon"]');
    await expect(phonon).toContainText('Available · 71 MB download');
    // Choosing the engine asks first, and saying no changes nothing.
    await phonon.getByRole('radio').click();
    const dialog = page.getByRole('dialog', { name: 'Download Phonon 31M?' });
    await expect(dialog).toContainText('huggingface.co/gradium/phonon-31m-en');
    await expect(dialog).toContainText('0a1604157a6c');
    await expect(dialog).toContainText('0ee17205f254');
    await expect(dialog).toContainText('65 MB');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(phonon.getByRole('radio')).not.toBeChecked();
    expect(await page.evaluate(() => window.__downloadCalls)).toEqual([]);
    expect(await savedEngine(page)).toBeUndefined();
    expect(ofPackage(seen)).toEqual([]);
    expect(outside(seen)).toEqual([]);
  });

  test('speaks from the app\'s own files with no outside request, and none at all for a second sentence', async ({ app: page, context }) => {
    test.skip(!HAVE_MODELS, NEEDS_MODELS);
    test.setTimeout(180_000);
    const seen = recordRequests(context);
    await boot(page);
    await serveModels(page);
    await settle(page, seen);
    const before = seen.length;
    const result = await page.evaluate(async ({ dir, route, sentences }) => {
      const { PhononTTS } = (await import(`/assets/lazy/${dir}/index.js`)) as typeof import('phonon-tts');
      const base = `${location.origin}${route}`;
      const t0 = performance.now();
      const tts = await PhononTTS.load({
        lang: 'en', quant: 'q8', cache: false, threads: 1, device: 'cpu', voices: ['Hadley'],
        model: {
          weights: { q8: `${base}phonon-31m-en/model.q8.gguf` }, tokenizer: `${base}phonon-31m-en/tokenizer.json`, config: `${base}phonon-31m-en/config.json`,
          voices: { Hadley: `${base}phonon-voices/voices/bXwrkHhURL1VFJdG.safetensors`, Zoey: `${base}phonon-voices/voices/NbpkqMVS3CJeq2j8.safetensors` }, defaultVoice: 'Hadley',
        },
      });
      const loadMs = performance.now() - t0;
      const runs: { label: string; chars: number; firstMs: number; totalMs: number; seconds: number; rms: number; peak: number; mark: number }[] = [];
      const speak = async (label: string, text: string, voice: string) => {
        const mark = performance.now();
        let first = 0;
        let samples = 0;
        let energy = 0;
        let peak = 0;
        for await (const pcm of tts.stream(text, { voice })) {
          if (!first) first = performance.now() - mark;
          samples += pcm.length;
          for (let i = 0; i < pcm.length; i++) {
            energy += pcm[i] * pcm[i];
            peak = Math.max(peak, Math.abs(pcm[i]));
          }
        }
        runs.push({ label, chars: text.length, firstMs: first, totalMs: performance.now() - mark, seconds: samples / tts.sampleRate, rms: Math.sqrt(energy / Math.max(1, samples)), peak, mark: performance.timeOrigin + mark });
      };
      await speak('short', sentences.short, 'Hadley');
      await speak('long', sentences.long, 'Hadley');
      await speak('short again', sentences.short, 'Hadley');
      await speak('another voice', sentences.short, 'Zoey');
      const info = { sampleRate: tts.sampleRate, threads: tts.threads, threadsReason: tts.threadsReason, device: tts.device, isolated: crossOriginIsolated };
      tts.dispose();
      return { loadMs, runs, info };
    }, { dir: PACKAGE_DIR!, route: ROUTE, sentences: { short: SHORT, long: LONG } });

    const made = seen.slice(before);
    expect(outside(made)).toEqual([]);
    // The worker asks for the package's own files and the four model files it was pointed at, nothing else.
    const models = made.filter((url) => url.includes(ROUTE)).map((url) => url.slice(url.indexOf(ROUTE) + ROUTE.length));
    expect(models.sort()).toEqual(['phonon-31m-en/config.json', 'phonon-31m-en/model.q8.gguf', 'phonon-31m-en/tokenizer.json', 'phonon-voices/voices/NbpkqMVS3CJeq2j8.safetensors', 'phonon-voices/voices/bXwrkHhURL1VFJdG.safetensors']);
    expect(made.filter((url) => !url.includes(ROUTE) && !url.includes(`/assets/lazy/${PACKAGE_DIR}/`))).toEqual([]);
    expect(made.some((url) => url.includes('wasm-threads') || url.includes('huggingface'))).toBe(false);
    // With the model and the voice loaded, synthesis asks for nothing: no request of any kind
    // between the start of the second sentence and the end of the third.
    const [second, third] = [result.runs[1], result.runs[2]];
    const during = seen.filter((_, i) => seen.times[i] >= second.mark && seen.times[i] <= third.mark + third.totalMs);
    expect(during).toEqual([]);

    expect(result.info).toMatchObject({ sampleRate: 24000, threads: 1, device: 'cpu', isolated: false });
    for (const run of result.runs) {
      // Speech at a sane length and level: 8 to 25 characters a second, clearly above silence, never clipped flat.
      expect(run.chars / run.seconds, `${run.label} characters per second`).toBeGreaterThan(8);
      expect(run.chars / run.seconds, `${run.label} characters per second`).toBeLessThan(25);
      expect(run.rms, `${run.label} level`).toBeGreaterThan(0.01);
      expect(run.peak, `${run.label} peak`).toBeLessThanOrEqual(1);
    }
    // The same text, voice and seed give the same audio.
    expect(result.runs[2].seconds).toBe(result.runs[0].seconds);

    const report = [
      `load average ${loadavg().map((n) => n.toFixed(1)).join(' ')}`,
      `model load ${Math.round(result.loadMs)} ms`,
      ...result.runs.map((r) => `${r.label}: ${r.chars} chars, first audio ${Math.round(r.firstMs)} ms, ${r.seconds.toFixed(2)} s of audio in ${Math.round(r.totalMs)} ms, ${(r.seconds * 1000 / r.totalMs).toFixed(1)}x real time`),
    ].join('\n');
    test.info().annotations.push({ type: 'phonon', description: report });
    console.log(`[phonon] ${report.replaceAll('\n', '\n[phonon] ')}`);
  });

  test('first use from settings is one dialog, then Phonon reads the note', async ({ app: page, context }) => {
    test.skip(!HAVE_MODELS, NEEDS_MODELS);
    test.setTimeout(180_000);
    await page.addInitScript(() => {
      window.__played = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        const data = this.buffer?.getChannelData(0);
        if (data) {
          let energy = 0;
          for (let i = 0; i < data.length; i++) energy += data[i] * data[i];
          window.__played.push({ at: performance.now(), seconds: data.length / this.buffer!.sampleRate, rms: Math.sqrt(energy / Math.max(1, data.length)) });
        }
        return start.apply(this, args);
      };
    });
    const seen = recordRequests(context);
    await boot(page);
    await serveModels(page);
    await seed(page, { [NOTE]: TEXT });
    await page.evaluate(async (note) => {
      await window.__tessera!.workspace.openFile(note);
    }, NOTE);
    await stubBridge(page);
    await openSettings(page);

    const phonon = page.locator('[data-engine="phonon"]');
    await expect(phonon.getByText('Recommended', { exact: true })).toBeVisible();
    await phonon.getByRole('radio').click();
    await page.getByRole('dialog', { name: 'Download Phonon 31M?' }).getByRole('button', { name: 'Download 71 MB' }).click();
    await expect(phonon).toContainText('Installed · 71 MB');
    await expect(phonon.getByRole('radio')).toBeChecked();
    expect(await page.evaluate(() => window.__downloadCalls)).toEqual(['phonon']);
    expect(await savedEngine(page)).toBe('phonon');
    await expect(page.getByRole('combobox', { name: 'Voice' }).locator('option')).toHaveCount(26);
    await page.keyboard.press('Escape');

    const pressed = await page.evaluate(() => {
      window.__played = [];
      const at = performance.now();
      void window.__tessera!.commands.execute('read-aloud:read-note');
      return at;
    });
    const player = page.locator('.ra-player');
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 60_000 });
    await expect(player.locator('.ra-voice')).toHaveAttribute('title', 'Phonon 31M: Hadley');
    await expect.poll(() => page.evaluate(() => window.__played.reduce((n, p) => n + p.seconds, 0)), { timeout: 60_000 }).toBeGreaterThan(4);
    const played = await page.evaluate(() => window.__played);
    expect(Math.max(...played.map((p) => p.rms))).toBeGreaterThan(0.01);
    const firstSound = played.find((p) => p.rms > 0.005)!;
    console.log(`[phonon] in the player, a cold start: first audio ${Math.round(firstSound.at - pressed)} ms after the command (worker start and model load included), load average ${loadavg().map((n) => n.toFixed(1)).join(' ')}`);

    // Jumping ahead cancels what was being made and reads from the new sentence.
    await page.getByRole('button', { name: 'Next sentence' }).click();
    await expect(player.locator('.ra-count')).toHaveText(/^[23]\/4$/);
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 30_000 });

    // Speed is the player's own; another voice is fetched from the app's origin and the reading goes on.
    await page.locator('.ra-rate').click();
    await page.locator('.menu-item', { hasText: '1.5×' }).click();
    await expect(page.locator('.ra-rate')).toHaveText('1.5×');
    await player.locator('.ra-voice').click();
    await page.locator('.menu-item', { hasText: 'Preston' }).click();
    await expect(player.locator('.ra-voice')).toHaveAttribute('title', 'Phonon 31M: Preston');
    const buffers = await page.evaluate(() => window.__played.length);
    await expect.poll(() => page.evaluate(() => window.__played.length), { timeout: 30_000 }).toBeGreaterThan(buffers);
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(player).toHaveAttribute('data-status', 'paused');
    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:stop'));
    await expect(player).toHaveCount(0);

    expect(outside(seen)).toEqual([]);
    expect(seen.some((url) => url.includes('huggingface'))).toBe(false);
  });
});
