import { test, expect, _electron as electron, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, ROOT, tempDir, waitForWorkspace } from './electron_harness';
import { fixtureLab, LAB_TEST_ENV } from './read_aloud_lab_fixture';

// The player with a voice lab engine after the normal UI flow: choose the folder and the engine in
// settings, read a note, pause, resume, switch engine mid-read and stop. The lab runs the fake helper.

const SENTENCES = Array.from({ length: 40 }, (_, i) => `Northlight shipped warehouse arm number ${i + 1} to the northern depot today.`);
const NOTE = `# Northlight log\n\n${SENTENCES.join(' ')}\n`;

test.beforeAll(() => buildApp());

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Records each player status change, with "gone" when the player closes. */
async function watchStatus(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __raStatus: string[] };
    w.__raStatus = [];
    const tick = () => {
      const s = document.querySelector('.ra-player')?.getAttribute('data-status') ?? 'gone';
      if (w.__raStatus[w.__raStatus.length - 1] !== s) w.__raStatus.push(s);
    };
    new MutationObserver(tick).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status'] });
    tick();
  });
  return () => page.evaluate(() => (window as unknown as { __raStatus: string[] }).__raStatus);
}

test('reads with a voice lab engine chosen in settings, then pauses, resumes, switches and stops', async () => {
  test.skip(process.platform !== 'darwin', 'The voice lab is macOS only');
  test.setTimeout(180_000);
  const root = tempDir('lab-player');
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '.tessera'), { recursive: true });
  writeFileSync(join(vault, 'Log.md'), NOTE);
  const lab = fixtureLab(root);
  const app = await electron.launch({
    args: [process.env.TESSERA_ELECTRON_ENTRY ?? ROOT, `--user-data-dir=${join(root, 'user-data')}`],
    env: { ...process.env, ...LAB_TEST_ENV, TESSERA_TEST_VAULT: vault, TESSERA_TEST_PICK_FOLDER: lab },
    timeout: 60_000,
  });
  const stdout: string[] = [];
  app.process().stdout?.on('data', (d: Buffer) => stdout.push(...d.toString().split('\n')));
  const pids = () => stdout.flatMap((l) => /\[read-aloud\] pid:(\d+)/.exec(l)?.[1] ?? []).map(Number);
  try {
    const page = await app.firstWindow();
    await waitForWorkspace(page);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Log.md'));
    await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 30_000 });

    // Settings: choose the lab folder, then the engine.
    await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
    const engines = page.getByRole('radiogroup', { name: 'Speech engine' });
    await expect(engines).toBeVisible();
    await page.getByRole('region', { name: 'Voice lab trial' }).getByRole('button', { name: 'Choose folder' }).click();
    const phonon = engines.locator('[data-engine="lab-phonon"] input[type="radio"]');
    await expect(phonon).toBeEnabled({ timeout: 15_000 });
    await phonon.check();
    await expect.poll(() => pids().length, { timeout: 15_000 }).toBe(1);
    await page.keyboard.press('Escape');
    await expect(engines).toBeHidden();

    const statuses = await watchStatus(page);
    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:read-note'));
    const player = page.locator('.ra-player');
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 20_000 });
    await expect(player.locator('.ra-voice')).toHaveAttribute('title', /^Phonon 31M English:/);
    // The preloaded helper reads; no second one starts.
    expect(pids()).toHaveLength(1);

    await player.getByRole('button', { name: 'Pause' }).click();
    await expect(player).toHaveAttribute('data-status', 'paused');
    const at = await player.locator('.ra-count').textContent();
    await page.waitForTimeout(500);
    await expect(player.locator('.ra-count')).toHaveText(at!);
    await player.getByRole('button', { name: 'Resume' }).click();
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 10_000 });

    // Switch engine from the player's voice menu while reading.
    await player.locator('.ra-voice').click();
    await page.getByRole('menuitemcheckbox', { name: 'Kokoro 82M (reference)' }).click();
    await expect(player.locator('.ra-voice')).toHaveAttribute('title', /^Kokoro 82M \(reference\):/, { timeout: 10_000 });
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 20_000 });
    await expect.poll(() => pids().length, { timeout: 10_000 }).toBe(2);
    const [first, second] = pids();
    // One engine holds memory at a time: the switch stopped the first helper.
    await expect.poll(() => alive(first), { timeout: 5000 }).toBe(false);
    expect(alive(second)).toBe(true);

    await player.getByRole('button', { name: 'Stop reading' }).click();
    await expect(player).toBeHidden();
    const seen = await statuses();
    // Pause and resume, then the switch, then stop; the player never fell back to idle in between.
    expect(seen[0]).toBe('gone');
    expect(seen.slice(1, seen.indexOf('paused'))).toContain('playing');
    expect(seen.slice(seen.indexOf('paused') + 1)).toContain('playing');
    expect(seen[seen.length - 1]).toBe('gone');
    expect(seen.filter((s) => s === 'gone')).toHaveLength(2);
    expect(seen).not.toContain('idle');
  } finally {
    await app.close();
  }
  // Quitting stops every helper, including the one kept warm after stop.
  expect(pids().length).toBeGreaterThanOrEqual(2);
  for (const pid of pids()) await expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false);
});
