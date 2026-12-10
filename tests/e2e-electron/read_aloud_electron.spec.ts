import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, ROOT, tempDir, waitForWorkspace } from './electron_harness';

// Read aloud in the desktop app: the test-tone engine in the renderer, and the fake helper process
// behind IPC. Assertions are on player state and IPC results, never on sound.

const NOTE = '# Northlight briefing\n\nNorthlight builds warehouse arms. Revenue grew in the third quarter.\n\n- Motors are scarce.\n- A rival cut prices.\n';

test.beforeAll(() => buildApp());

async function launch(root: string): Promise<{ app: ElectronApplication; stdout: string[]; requests: string[] }> {
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '.tessera'), { recursive: true });
  writeFileSync(join(vault, 'Briefing.md'), NOTE);
  const app = await electron.launch({
    args: [process.env.TESSERA_ELECTRON_ENTRY ?? ROOT, `--user-data-dir=${join(root, 'user-data')}`],
    env: { ...process.env, TESSERA_TEST_VAULT: vault, TESSERA_READ_ALOUD_TEST_HELPER: join(ROOT, 'tests/fixtures/readAloud/fake_helper.mjs') },
    timeout: 60_000,
  });
  const stdout: string[] = [];
  app.process().stdout?.on('data', (d: Buffer) => stdout.push(...d.toString().split('\n')));
  const requests: string[] = [];
  // Every request any window makes over the network is recorded from launch on; the app serves itself over app: and vault:.
  app.context().on('request', (r) => {
    if (/^(https?|wss?):/.test(r.url())) requests.push(r.url());
  });
  const page = await app.firstWindow();
  await waitForWorkspace(page);
  return { app, stdout, requests };
}

test('reads a note with the test engine and the helper process, with no network request', async () => {
  test.setTimeout(180_000);
  const root = tempDir('read-aloud');
  const { app, stdout, requests } = await launch(root);
  try {
    const page = await app.firstWindow();
    await page.evaluate(async () => {
      localStorage.setItem('tessera:read-aloud-test-engine', '1');
      const t = window.__tessera!;
      t.settings.setData('read-aloud', { engine: 'test-tones', rate: 1 });
      await t.workspace.openFile('Briefing.md');
    });
    await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 30_000 });

    // The renderer engine.
    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:read-note'));
    const player = page.locator('.ra-player');
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 15_000 });
    await expect(page.locator('.ra-count')).toHaveText(/^\d+\/5$/);
    await expect(page.locator('.ra-count')).not.toHaveText('1/5', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Stop reading' }).click();
    await expect(player).toHaveCount(0);

    // The bridge offers the helper engine only because the test variable is set.
    const bridge = await page.evaluate(async () => {
      const ra = window.tesseraNative!.readAloud!;
      return { engines: await ra.engines(), files: await ra.files('test-helper') };
    });
    expect(bridge.engines).toEqual(['test-helper']);
    expect(bridge.files).toMatchObject({ complete: true });

    // Direct IPC: a request streams PCM back from the helper.
    const direct = await page.evaluate(async () => {
      const ra = window.tesseraNative!.readAloud!;
      await ra.load('test-helper');
      const got = { samples: 0, rate: 0, words: 0, done: false, error: '' };
      await new Promise<void>((resolve) => {
        const off = ra.onEvent((id, e) => {
          if (id !== 'probe-1') return;
          if (e.type === 'audio') {
            got.samples += e.samples.length;
            got.rate = e.sampleRate;
          } else if (e.type === 'words') got.words = e.words.length;
          else {
            if (e.type === 'error') got.error = e.message;
            got.done = true;
            off();
            resolve();
          }
        });
        void ra.synthesize('probe-1', 'test-helper', 'Three short words', 'low');
      });
      // The helper tries to open a socket and reports what happened.
      await new Promise<void>((resolve) => {
        const off = ra.onEvent((id, e) => {
          if (id === 'probe-2' && (e.type === 'done' || e.type === 'error')) {
            off();
            resolve();
          }
        });
        void ra.synthesize('probe-2', 'test-helper', 'probe-network', 'low');
      });
      return got;
    });
    expect(direct).toEqual({ samples: 3 * 800, rate: 16000, words: 3, done: true, error: '' });
    await expect.poll(() => stdout.find((l) => l.includes('[read-aloud] network:'))).toMatch(/network:denied/);

    // The player through the helper engine.
    await page.evaluate(() => window.__tessera!.settings.setData('read-aloud', { engine: 'test-helper', rate: 1 }));
    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:read-note'));
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 15_000 });
    await expect(page.locator('.ra-voice')).toContainText(/Low|High/);
    await expect(page.locator('.ra-count')).not.toHaveText('1/5', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(player).toHaveAttribute('data-status', 'paused');
    await page.getByRole('button', { name: 'Stop reading' }).click();
    await expect(player).toHaveCount(0);

    // The macOS system voices through Web Speech, on-device voices only.
    const local = await page.evaluate(async () => {
      let voices = speechSynthesis.getVoices();
      for (let i = 0; i < 50 && !voices.length; i++) {
        await new Promise((r) => setTimeout(r, 100));
        voices = speechSynthesis.getVoices();
      }
      return voices.filter((v) => v.localService).length;
    });
    expect(local).toBeGreaterThan(0);
    await page.evaluate(() => window.__tessera!.settings.setData('read-aloud', { engine: 'system', rate: 3 }));
    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:read-note'));
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 15_000 });
    await expect(page.locator('.ra-count')).not.toHaveText('1/5', { timeout: 20_000 });
    await page.getByRole('button', { name: 'Stop reading' }).click();
    await expect(player).toHaveCount(0);

    expect(requests).toEqual([]);
  } finally {
    await app.close();
  }
});
