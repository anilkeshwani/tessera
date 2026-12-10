import type { Page } from '@playwright/test';
import type { NativeReadAloud, NativeVoiceLabStatus } from '../../src/platform/tesseraNative';
import { waitForTheme } from './harness';
import { boot, expect, seed, test } from './panes_harness';

const ENGINES = [
  { id: 'lab-ming', name: 'Ming 3.0 TTS 0.5B', maker: 'inclusionAI', size: '1.0 GB', bytes: 1e9, speed: '2x real time', license: 'MIT', trialOnly: false },
  { id: 'lab-breeze', name: 'Breeze TTS 2', maker: 'BreezeBlue', size: '900 MB', bytes: 9e8, speed: '1.1x real time', license: 'BreezeBlue Research and Non-Commercial License', trialOnly: true },
  { id: 'lab-voxtral', name: 'Voxtral TTS 4B', maker: 'Mistral AI', size: '4.0 GB', bytes: 4e9, speed: '2x real time', license: 'CC BY-NC 4.0', trialOnly: true },
  { id: 'lab-qwen3', name: 'Qwen3 TTS 1.7B CustomVoice', maker: 'Alibaba Cloud (Qwen)', size: '2.0 GB', bytes: 2e9, speed: '1.8x real time', license: 'Apache-2.0', trialOnly: false },
  { id: 'lab-phonon', name: 'Phonon 31M English', maker: 'Gradium', size: '0 B', bytes: 0, speed: '15x real time', license: 'Apache-2.0', trialOnly: false },
  { id: 'lab-kokoro', name: 'Kokoro 82M (reference)', maker: 'hexgrad', size: '82 MB', bytes: 82e6, speed: '16x real time', license: 'Apache-2.0', trialOnly: false },
];

const FOLDER = '/example/voice-lab';
const PROBLEM = 'Model folder missing: models/phonon';
const WARNING = 'Check the voice lab folder.';
const TOGGLE_DEV = 'read-aloud:toggle-developer-options';

async function stubVoiceLab(page: Page, chosen = false) {
  const empty: NativeVoiceLabStatus = {
    folders: [],
    labs: [],
    infos: [],
    measured: {},
    engines: Object.fromEntries(ENGINES.map(({ id }) => [id, { available: false, bytes: 0, problem: 'No voice lab folder' }])),
  };
  const selected: NativeVoiceLabStatus = {
    folders: [FOLDER],
    labs: [{ folder: FOLDER, valid: true, problems: [WARNING], manifest: false, engines: ENGINES.map(({ id }) => id) }],
    infos: [],
    measured: {},
    engines: Object.fromEntries(ENGINES.map(({ id, bytes }) => [id, bytes ? { available: true, bytes } : { available: false, bytes, problem: PROBLEM }])),
  };

  // Boot with the web host before exposing the read aloud bridge.
  await page.evaluate(({ empty, selected, chosen }) => {
    let status = chosen ? selected : empty;
    const listeners = new Set<Parameters<NativeReadAloud['onEvent']>[0]>();
    let releaseLoad: (() => void) | undefined;
    window.addEventListener('test:release-voice-load', () => releaseLoad?.());
    const readAloud: Partial<NativeReadAloud> = {
      engines: async () => Object.keys(status.engines).filter((id) => status.engines[id].available),
      setContextMenu: () => {},
      voiceLab: async () => status,
      chooseVoiceLab: async () => (status = selected),
      clearVoiceLab: async () => (status = empty),
      load: async () => {
        await new Promise<void>((resolve) => { releaseLoad = resolve; });
        return { sampleRate: 24000, voices: [] };
      },
      onEvent: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      synthesize: async (id) => {
        const samples = Float32Array.from({ length: 48000 }, (_, i) => 0.1 * Math.sin(i / 10));
        for (const fn of listeners) {
          fn(id, { type: 'audio', samples, sampleRate: 24000 });
          fn(id, { type: 'done' });
        }
      },
      unload: async () => {},
      cancel: () => {},
    };
    window.tesseraNative = { readAloud } as typeof window.tesseraNative;
  }, { empty, selected, chosen });
}

async function openSettings(page: Page) {
  await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'));
  await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
  await expect(page.getByRole('radiogroup', { name: 'Speech engine' })).toBeVisible();
}

const run = (page: Page, id: string) => page.evaluate((command) => window.__tessera!.commands.execute(command), id);
const lab = (page: Page) => page.getByRole('region', { name: 'Voice lab trial' });

test.describe('read aloud voice lab', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop voice lab');

  test('hides the voice lab without the native API', async ({ app: page }) => {
    await boot(page);
    await openSettings(page);
    await expect(lab(page)).toHaveCount(0);
  });

  test('chooses a folder, lists the trial engines and refreshes selectable engines', async ({ app: page }) => {
    await boot(page);
    await stubVoiceLab(page);
    await openSettings(page);
    const section = lab(page);
    const choose = section.getByRole('button', { name: 'Choose folder' });
    await expect(section.getByText('No folder chosen')).toBeVisible();
    await expect(choose).toBeEnabled();
    await choose.click();
    await expect(section.getByText(FOLDER)).toBeVisible();
    await expect(section.getByText(WARNING)).toBeVisible();
    const rows = section.locator('[data-engine]');
    await expect(rows).toHaveCount(ENGINES.length);
    for (const [i, engine] of ENGINES.entries()) {
      const row = rows.nth(i);
      await expect(row).toHaveAttribute('data-engine', engine.id);
      for (const text of [engine.name, engine.maker, engine.size, engine.license, engine.speed]) {
        await expect(row).toContainText(text);
      }
      await expect(row.getByText('Trial only', { exact: true })).toHaveCount(engine.trialOnly ? 1 : 0);
    }
    await expect(section.locator('[data-engine="lab-phonon"]')).toContainText(PROBLEM);
    const picker = page.getByRole('radiogroup', { name: 'Speech engine' });
    // Light engines first; the heavy ones sit in a collapsed group.
    await expect(picker.locator('[data-engine="lab-kokoro"]')).toBeVisible();
    const breeze = picker.locator('[data-engine="lab-breeze"]');
    await expect(breeze).toBeHidden();
    await picker.getByText(/^Experimental, may stutter \(4\)/).click();
    await expect(breeze.getByRole('radio')).toBeEnabled();
    await expect(breeze).toContainText('BreezeBlue · BreezeBlue Research and Non-Commercial License');
    await expect(breeze).toContainText('Not measured under load yet');
    await expect(breeze.getByText('Trial only', { exact: true })).toBeVisible();
    await expect(picker.getByRole('radio', { name: /Phonon/ })).toHaveCount(0);
    for (const skin of ['', 'builtin:mosaic', 'builtin:editorial', 'builtin:instrument']) {
      await page.evaluate(() => window.__tessera!.settings.set('appearance', 'themeName', ''));
      await waitForTheme(page, '');
      await page.evaluate((skin) => window.__tessera!.settings.set('appearance', 'themeName', skin), skin);
      await waitForTheme(page, skin);
      for (const scheme of ['light', 'dark'] as const) {
        await page.evaluate((scheme) => window.__tessera!.settings.set('appearance', 'theme', scheme), scheme);
        await expect(page.locator('html')).toHaveClass(new RegExp(`\\btheme-${scheme}\\b`));
        const overflow = await section.evaluate((el) => el.scrollWidth > el.clientWidth);
        expect(overflow, `${skin || 'vanilla'} in ${scheme} mode`).toBe(false);
      }
    }
    await section.getByRole('button', { name: 'Forget folder' }).click();
    await expect(section.getByText('No folder chosen')).toBeVisible();
    await expect(breeze).toHaveCount(0);
  });

  test('shows developer chunk settings and saves or clears an override', async ({ app: page }) => {
    await page.addInitScript(() => localStorage.setItem('tessera:read-aloud-dev', '1'));
    await boot(page);
    await stubVoiceLab(page, true);
    await openSettings(page);
    const selects = lab(page).getByRole('combobox', { name: /^Chunks for / });
    await expect(selects).toHaveCount(6);
    const chunks = lab(page).getByRole('combobox', { name: 'Chunks for Ming 3.0 TTS 0.5B' });
    await expect(chunks.locator('option')).toHaveText([
      'Engine default (one sentence per call)',
      'One sentence per call',
      'Up to two sentences per call',
      'A paragraph per call',
    ]);
    const savedChunks = () => page.evaluate(() => window.__tessera!.settings.data('read-aloud', { chunking: {} }).chunking);
    await chunks.selectOption('pair');
    expect(await savedChunks()).toEqual({ 'lab-ming': 'pair' });
    await chunks.selectOption('');
    expect(await savedChunks()).toEqual({});
    await run(page, TOGGLE_DEV);
    await expect(page.getByText('Read aloud developer options are off.')).toBeVisible();
    await expect(selects).toHaveCount(0);
    await run(page, TOGGLE_DEV);
    await expect(page.getByText('Read aloud developer options are on.')).toBeVisible();
    await expect(selects).toHaveCount(6);
  });

  test('shows and announces preparation during a slow engine load', async ({ app: page }) => {
    await boot(page);
    await stubVoiceLab(page, true);
    const note = 'Voice lab test.md';
    await seed(page, { [note]: 'A short test sentence. Another sentence follows.' });
    await page.evaluate(async (note) => {
      const app = window.__tessera!;
      app.settings.setData('read-aloud', { engine: 'lab-ming' });
      await app.workspace.openFile(note);
    }, note);
    await openSettings(page);
    await expect(page.getByRole('radio', { name: 'Ming 3.0 TTS 0.5B' })).toBeChecked();
    await page.keyboard.press('Escape');
    await run(page, 'read-aloud:read-note');
    const player = page.getByRole('toolbar', { name: 'Read aloud' });
    await expect(player).toHaveAttribute('data-status', 'loading');
    const prepare = player.getByRole('button', { name: 'Preparing voice' });
    await expect(prepare).toBeEnabled();
    await expect(player.locator('.ra-left')).toHaveText('Preparing voice');
    await expect(page.locator('.ra-host [aria-live="polite"]')).toHaveText('Preparing voice');
    await prepare.click();
    await page.evaluate(() => window.dispatchEvent(new Event('test:release-voice-load')));
    await expect(player).toHaveAttribute('data-status', 'paused');
    await expect(player.getByRole('button', { name: 'Resume' })).toBeVisible();
  });
});
