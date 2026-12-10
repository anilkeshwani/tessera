import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { NativeReadAloud } from '../../src/platform/tesseraNative';
import { waitForTheme } from './harness';
import { boot, expect, seed, test } from './panes_harness';

// Visual review of the read aloud UI in every skin and color scheme. Shots go to RA_SHOTS_DIR as
// `<skin>-<light|dark>-<state>.png`. The native read aloud bridge is stubbed, so each state is forced
// deterministically. The native context menu entries cannot be captured in the web build.
const DIR = process.env.RA_SHOTS_DIR;
test.skip(!DIR, 'set RA_SHOTS_DIR to take screenshots');
if (DIR) mkdirSync(DIR, { recursive: true });

test.use({ viewport: { width: 1280, height: 800 } });

const SKINS = [
  { name: 'vanilla', theme: '' },
  { name: 'mosaic', theme: 'builtin:mosaic' },
  { name: 'editorial', theme: 'builtin:editorial' },
  { name: 'instrument', theme: 'builtin:instrument' },
];

const NOTE = 'Briefing.md';
const TEXT = [
  '# Northlight Robotics',
  '',
  'Northlight Robotics builds warehouse arms. Revenue grew 12% in Q3.',
  '',
  'The board meets on Tuesday. Dr. Amara Okafor chairs it.',
  '',
  '## Risks',
  '',
  '- Supply of motors is tight.',
  '- A rival launched a cheaper arm.',
  '',
  'Closing remarks follow here.',
  '',
].join('\n');

const ENGINES = [
  ['lab-ming', 'Ming 3.0 TTS 0.5B', 1e9, false],
  ['lab-breeze', 'Breeze TTS 2', 9e8, true],
  ['lab-voxtral', 'Voxtral TTS 4B', 4e9, true],
  ['lab-qwen3', 'Qwen3 TTS 1.7B CustomVoice', 2e9, false],
  ['lab-phonon', 'Phonon 31M English', 0, false],
  ['lab-kokoro', 'Kokoro 82M (reference)', 82e6, false],
] as const;
const FOLDER = '/example/voice-lab';

type Mode = 'play' | 'catchup' | 'notice' | 'hold-load';
type RaWindow = Window & { __ra: { mode: Mode; calls: number; release: () => void } };

/** Replaces the native bridge with a stub whose behavior follows `window.__ra.mode`. */
async function stubNative(page: Page) {
  await page.evaluate(
    ({ engines, folder }) => {
      const ra = { mode: 'play' as Mode, calls: 0, held: [] as (() => void)[], release() { for (const r of ra.held.splice(0)) r(); } };
      (window as unknown as RaWindow).__ra = ra as unknown as RaWindow['__ra'];
      const hold = () => new Promise<void>((resolve) => ra.held.push(resolve));
      const listeners = new Set<Parameters<NativeReadAloud['onEvent']>[0]>();
      const emit = (id: string, ev: Parameters<Parameters<NativeReadAloud['onEvent']>[0]>[1]) => {
        for (const fn of listeners) fn(id, ev);
      };
      const tone = (seconds: number) => Float32Array.from({ length: Math.round(24000 * seconds) }, (_, i) => 0.05 * Math.sin(i / 10));
      // A light lab with engines.json beside the built-in one, with that lab's figures of 2026-12-10.
      const light = (id: string, name: string, license: { id: string; summary: string }, m: [number, number, number, number], trialOnly?: boolean) => ({
        id, name, maker: 'Lab', description: `${name} on this Mac's CPU.`, runtimeName: 'ONNX Runtime CPU', runtime: 'helper' as const, output: 'pcm' as const, trialOnly,
        voices: [{ id: 'v', name: 'Voice', lang: 'en' }], files: [], license, chunking: { kind: 'sentence' as const }, usesContext: false, normalize: true, voiceLab: true, sampleRate: 24000,
        budget: { realTimeFactor: m[0], loadedRealTimeFactor: m[1], memoryMb: m[2], firstAudioMs: m[3], measuredOn: 'Apple M5 2026-12-10, busy Mac + 4 CPU threads' },
      });
      const infos = [
        light('light-phonon', 'Phonon 31M', { id: 'Apache-2.0', summary: 'Weights, tokenizer and voices Apache-2.0 (Gradium).' }, [11.23, 10.65, 300, 195]),
        light('light-kitten-mini', 'Kitten TTS Mini 0.8', { id: 'Apache-2.0', summary: 'Weights Apache-2.0. Front end eSpeak NG, GPL-3.0-or-later, loaded in the helper process.' }, [11.21, 3.69, 715, 927]),
        light('light-supertonic', 'Supertonic 3', { id: 'OpenRAIL-M', summary: 'Code MIT, weights OpenRAIL-M: published output must be labeled as machine generated.' }, [2.58, 1.8, 660, 1821], true),
      ];
      const status = {
        folders: [folder, `${folder}-light`],
        labs: [
          { folder, valid: true, problems: ['Check the voice lab folder.'], manifest: false, engines: engines.map(([id]) => String(id)) },
          { folder: `${folder}-light`, valid: true, problems: [], manifest: true, engines: infos.map((i) => i.id) },
        ],
        infos,
        measured: {},
        engines: {
          ...Object.fromEntries(engines.map(([id, , bytes]) => [id, bytes ? { available: true, bytes } : { available: false, bytes, problem: 'Model folder missing: models/phonon' }])),
          ...Object.fromEntries(infos.map((i) => [i.id, { available: true, bytes: 1e8 }])),
        },
      };
      const readAloud: Partial<NativeReadAloud> = {
        engines: async () => [...engines.filter(([, , bytes]) => bytes).map(([id]) => String(id)), ...infos],
        setContextMenu: () => {},
        voiceLab: async () => status as never,
        chooseVoiceLab: async () => status as never,
        clearVoiceLab: async () => status as never,
        load: async () => {
          if (ra.mode === 'hold-load' || ra.mode === 'notice') {
            if (ra.mode === 'hold-load' || ra.calls > 0) await hold();
          }
          return { sampleRate: 24000, voices: [{ id: 'aria', name: 'Aria', lang: 'en-US' }, { id: 'noor', name: 'Noor', lang: 'en-GB' }] };
        },
        onEvent: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        synthesize: async (id) => {
          const n = ++ra.calls;
          if (ra.mode === 'catchup' && n > 1) return hold();
          if (ra.mode === 'notice') {
            emit(id, { type: 'error', message: 'Voice engine stopped; restarting' });
            return;
          }
          emit(id, { type: 'audio', samples: tone(ra.mode === 'catchup' ? 0.4 : 12), sampleRate: 24000 });
          emit(id, { type: 'done' });
        },
        unload: async () => {},
        cancel: () => {},
      };
      window.tesseraNative = { readAloud } as typeof window.tesseraNative;
    },
    { engines: ENGINES.map(([id, , bytes]) => [id, '', bytes]), folder: FOLDER },
  );
}

const run = (page: Page, id: string) => page.evaluate((c) => window.__tessera!.commands.execute(c), id);
const player = (page: Page) => page.locator('.ra-player');

/** Screenshot of an element's box plus a margin, taken from the page so the surroundings show. */
async function around(page: Page, target: Locator, path: string, pad = 14) {
  await page.waitForTimeout(250);
  const box = (await target.boundingBox())!;
  const vp = page.viewportSize()!;
  const x = Math.max(0, box.x - pad);
  const y = Math.max(0, box.y - pad);
  await page.screenshot({ path, clip: { x, y, width: Math.min(vp.width - x, box.width + 2 * pad), height: Math.min(vp.height - y, box.height + 2 * pad) } });
}

let engineCounter = 0;

/** Starts reading with `mode` on an engine that has not been loaded yet, so a held load is hit. */
async function startReading(page: Page, mode: Mode, mount: 'live' | 'reading' = 'live') {
  await page.evaluate(({ mode }) => {
    const ra = (window as unknown as RaWindow).__ra;
    ra.release();
    ra.mode = mode;
    ra.calls = 0;
  }, { mode });
  const engine = ENGINES.filter(([, , bytes]) => bytes)[engineCounter++ % 5][0];
  await page.evaluate(async ({ engine, mount }) => {
    const app = window.__tessera!;
    app.settings.setData('read-aloud', { engine });
    const leaf = await app.workspace.openFile('Briefing.md');
    leaf.patchState({ mode: mount });
  }, { engine, mount });
  await run(page, 'read-aloud:read-note');
}

async function stopReading(page: Page) {
  await page.evaluate(() => (window as unknown as RaWindow).__ra.release());
  await run(page, 'read-aloud:stop');
  await expect(player(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as RaWindow).__ra.release());
}

async function setScheme(page: Page, scheme: 'light' | 'dark') {
  await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
  await expect(page.locator('html')).toHaveClass(new RegExp(`\\btheme-${scheme}\\b`));
  await page.waitForTimeout(150);
}

for (const skin of SKINS) {
  test(`read aloud shots: ${skin.name}`, async ({ app: page, isMobile }) => {
    test.skip(isMobile, 'desktop layout');
    test.setTimeout(240_000);
    await boot(page);
    await stubNative(page);
    await seed(page, { [NOTE]: TEXT });
    await page.evaluate(async () => {
      window.__tessera!.settings.setData('read-aloud', { engine: 'lab-ming', rate: 1, trial: false, highlight: true });
      await window.__tessera!.workspace.openFile('Briefing.md');
    });
    await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 15_000 });
    await page.evaluate((t) => window.__tessera!.settings.set('appearance', 'themeName', t), skin.theme);
    await waitForTheme(page, skin.theme);

    for (const scheme of ['light', 'dark'] as const) {
      await setScheme(page, scheme);
      const file = (state: string) => join(DIR!, `${skin.name}-${scheme}-${state}.png`);
      const setTrial = (trial: boolean) => page.evaluate((trial) => window.__tessera!.settings.setData('read-aloud', { trial }), trial);
      await setTrial(false);

      // Playing, then paused, then the highlight in the editor.
      await startReading(page, 'play');
      await expect(player(page)).toHaveAttribute('data-status', 'playing', { timeout: 10_000 });
      await around(page, player(page), file('playing'));
      await run(page, 'read-aloud:next-sentence');
      await run(page, 'read-aloud:next-sentence');
      await expect(page.locator('.ra-player .ra-count')).toHaveText(/^3\//);
      await around(page, page.locator('.cm-editor').first(), file('highlight-editor'), 0);
      await page.getByRole('button', { name: 'Pause' }).click();
      await expect(player(page)).toHaveAttribute('data-status', 'paused');
      await around(page, player(page), file('paused'));

      // Compact mode: the status bar item, paused and playing.
      await page.getByRole('button', { name: 'Shrink to the status bar' }).click();
      await expect(page.locator('.ra-status')).toBeVisible();
      await around(page, page.locator('.ws-status').first(), file('status-bar-paused'), 0);
      await page.getByRole('button', { name: /Show the player/ }).click();
      await page.getByRole('button', { name: 'Resume' }).click();
      await expect(player(page)).toHaveAttribute('data-status', 'playing');
      await page.getByRole('button', { name: 'Shrink to the status bar' }).click();
      await around(page, page.locator('.ws-status').first(), file('status-bar-playing'), 0);
      await page.getByRole('button', { name: /Show the player/ }).click();
      await stopReading(page);

      // Rating star in the player and the rating dialog.
      await setTrial(true);
      await startReading(page, 'play');
      await expect(player(page)).toHaveAttribute('data-status', 'playing', { timeout: 10_000 });
      await around(page, player(page), file('playing-trial-star'));
      await page.getByRole('button', { name: 'Rate this voice' }).click();
      await page.getByRole('radio', { name: '4 of 5' }).click();
      await page.locator('.ra-rating-note').fill('Clear on numbers.');
      await around(page, page.locator('.ra-rating-dialog').first(), file('rating-dialog'), 8);
      await page.keyboard.press('Escape');
      await setTrial(false);
      await stopReading(page);

      // Highlight in reading view.
      await startReading(page, 'play', 'reading');
      await expect(player(page)).toHaveAttribute('data-status', 'playing', { timeout: 10_000 });
      await run(page, 'read-aloud:next-sentence');
      await run(page, 'read-aloud:next-sentence');
      await expect(page.locator('.ra-player .ra-count')).toHaveText(/^3\//);
      await around(page, page.locator('.md-rendered').first(), file('highlight-reading'), 0);
      await stopReading(page);

      // Preparing voice: the engine load is held.
      await startReading(page, 'hold-load');
      await expect(player(page)).toHaveAttribute('data-status', 'loading');
      await expect(page.locator('.ra-left')).toHaveText('Preparing voice');
      await around(page, player(page), file('loading'));
      await stopReading(page);

      // Catching up: one chunk plays, the next never arrives.
      await startReading(page, 'catchup');
      await expect(page.locator('.ra-left')).toHaveText('Catching up', { timeout: 15_000 });
      await around(page, player(page), file('catching-up'));
      await stopReading(page);

      // Notice: the helper stopped and the restart is held.
      await startReading(page, 'notice');
      await expect(page.locator('.ra-left')).toHaveText('Voice engine stopped; restarting', { timeout: 15_000 });
      await around(page, player(page), file('notice'));
      await stopReading(page);

      // Settings > Read aloud with the voice lab and the rating setting.
      await page.evaluate(() => window.__tessera!.settings.setData('read-aloud', { engine: 'lab-ming', trial: true }));
      await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
      const modal = page.locator('.modal-settings');
      await expect(page.getByRole('radiogroup', { name: 'Speech engine' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Voice lab trial' }).locator('[data-engine]')).toHaveCount(ENGINES.length + 3);
      await page.waitForTimeout(300);
      await modal.screenshot({ path: file('settings-top') });
      await page.getByRole('region', { name: 'Voice lab trial' }).scrollIntoViewIfNeeded();
      await modal.screenshot({ path: file('settings-voice-lab') });
      await page.getByRole('switch', { name: 'Rate voices while listening' }).scrollIntoViewIfNeeded();
      await modal.screenshot({ path: file('settings-rating') });
      await page.keyboard.press('Escape');
      if (await page.locator('.modal-settings').count()) await page.keyboard.press('Escape');
      await setTrial(false);
    }
  });
}
