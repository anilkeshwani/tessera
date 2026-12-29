import { test, expect } from '@playwright/test';
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, launch, tempDir, waitForWorkspace } from './electron_harness';

// NeuTTS Mini 1 in the desktop app on Apple silicon: the entry in settings with its gated download,
// and, when a local copy of the files exists, a note read by the helper process. Nothing here
// downloads: the copy is the folder the app's own download left (it holds verified.json), named by
// TESSERA_NEUTTS_MODELS.

const NOTE = '# Northlight briefing\n\nNorthlight shipped version 2 of its mapping tool on 3 March. Revenue grew by 12% in the third quarter.\n\nClosing remarks follow here.\n';
const MODELS = process.env.TESSERA_NEUTTS_MODELS ?? '';
const HAVE_MODELS = existsSync(join(MODELS, 'verified.json')) && existsSync(join(MODELS, 'model', 'neutts-backbone-q8_0.gguf'));
const helperFolders = () => readdirSync(tmpdir()).filter((name) => name.startsWith('tessera-neutts-'));

test.skip(process.platform !== 'darwin' || process.arch !== 'arm64', 'NeuTTS Mini 1 runs on Apple silicon Macs only');
test.beforeAll(() => buildApp());

async function open(root: string) {
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '.tessera'), { recursive: true });
  writeFileSync(join(vault, 'Briefing.md'), NOTE);
  // No saved Hugging Face login can reach the app from the machine that runs the test.
  const { app, page } = await launch({ vault, userData: join(root, 'user-data'), env: { HF_HOME: join(root, 'no-hf'), HF_TOKEN: '' } });
  const requests: string[] = [];
  app.context().on('request', (r) => {
    if (/^(https?|wss?):/.test(r.url())) requests.push(r.url());
  });
  await waitForWorkspace(page);
  await page.evaluate(() => window.__tessera!.workspace.openFile('Briefing.md'));
  await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 30_000 });
  return { app, page, requests };
}

test('lists NeuTTS with no lab folder, names both sources and the gated terms, and says what a download without a login needs', async () => {
  test.setTimeout(180_000);
  const { app, page } = await open(tempDir('neutts'));
  try {
    const pack = (await page.evaluate(() => window.tesseraNative!.readAloud!.downloadable!())).find((p) => p.engineId === 'neutts-mini')!;
    expect(pack).toMatchObject({ supported: true, runtime: true, complete: false, totalBytes: 89_412_218, gated: 'https://huggingface.co/neuphonic/neutts-mini-1' });
    expect(pack.reason).toBeUndefined();
    expect(pack.sources.map((s) => [s.name, s.files])).toEqual([['neuphonic/neutts-mini-1', 3], ['neutts', 1]]);
    expect(await page.evaluate(() => window.tesseraNative!.readAloud!.engines())).toEqual([]);

    await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
    const row = page.getByRole('radiogroup', { name: 'Speech engine' }).locator('[data-engine="neutts-mini"]');
    await expect(row).toContainText('Available · 89 MB download');
    await expect(row).toContainText('NeuTTS Open License 1.1');
    await row.getByRole('radio').click();
    const dialog = page.getByRole('dialog', { name: 'Download NeuTTS Mini 1?' });
    await expect(dialog.getByRole('row', { name: /huggingface\.co\/neuphonic\/neutts-mini-1/ })).toContainText('63e0677cc343');
    await expect(dialog.getByRole('row', { name: /pypi\.org\/neutts/ })).toContainText('2.1.0');
    await expect(dialog).toContainText('accept the model\'s terms: do that at https://huggingface.co/neuphonic/neutts-mini-1');
    await expect(dialog).toContainText('to huggingface.co and nowhere else');
    await dialog.getByRole('button', { name: /^Download/ }).click();
    // With no login the first gated file is never asked for, and the notice says what to do.
    await expect(page.getByText(/NeuTTS Mini 1 is a gated model\. Accept its terms at .* run "hf auth login" in a terminal/)).toBeVisible({ timeout: 60_000 });
    await expect(row.getByRole('radio')).not.toBeChecked();
    expect(await page.evaluate(() => window.tesseraNative!.readAloud!.engines())).toEqual([]);
  } finally {
    await app.close();
  }
});

test('reads a note with an installed NeuTTS in its helper and leaves nothing behind', async () => {
  test.skip(!HAVE_MODELS, 'needs a local copy of the downloaded NeuTTS files (TESSERA_NEUTTS_MODELS); the tests never download models');
  test.setTimeout(240_000);
  const root = tempDir('neutts-read');
  cpSync(MODELS, join(root, 'user-data', 'read-aloud', 'models', 'neutts-mini'), { recursive: true });
  const before = helperFolders();
  const { app, page, requests } = await open(root);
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
    expect(await page.evaluate(() => window.tesseraNative!.readAloud!.engines())).toEqual(['neutts-mini']);
    await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
    const row = page.getByRole('radiogroup', { name: 'Speech engine' }).locator('[data-engine="neutts-mini"]');
    await expect(row).toContainText('Installed');
    await row.getByRole('radio').click();
    await expect(row.getByRole('radio')).toBeChecked();
    await page.keyboard.press('Escape');

    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:read-note'));
    const player = page.locator('.ra-player');
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 90_000 });
    await expect(player.locator('.ra-voice')).toHaveAttribute('title', 'NeuTTS Mini 1: Arthur');
    expect(helperFolders().length).toBe(before.length + 1);
    const played = () => page.evaluate(() => (window as unknown as { __played: { seconds: number; rms: number }[] }).__played);
    await expect.poll(async () => (await played()).reduce((n, p) => n + p.seconds, 0), { timeout: 90_000 }).toBeGreaterThan(3);
    expect(Math.max(...(await played()).map((p) => p.rms))).toBeGreaterThan(0.01);
    await expect(page.locator('.ra-count')).not.toHaveText('1/4', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Next sentence' }).click();
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Stop reading' }).click();
    await expect(player).toHaveCount(0);
    expect(requests).toEqual([]);
  } finally {
    await app.close();
  }
  // The helper's unpacked library goes when the app does.
  await expect.poll(() => helperFolders().length, { timeout: 15_000 }).toBe(before.length);
});
