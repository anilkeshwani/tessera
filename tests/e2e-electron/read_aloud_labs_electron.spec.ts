import { test, expect, _electron as electron } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, ROOT, tempDir, waitForWorkspace } from './electron_harness';
import { fixtureLab, fixtureManifestLab, LAB_TEST_ENV } from './read_aloud_lab_fixture';

// Two voice lab folders through the settings UI: one with the built-in layout and one with
// engines.json. Both run the fake helper, so grouping, measuring and forgetting run without models.

const NOTE = '# Northlight briefing\n\nNorthlight builds warehouse arms. Revenue grew in the third quarter.\n';

test.beforeAll(() => buildApp());

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('two lab folders: grouping, a refused engine, measuring, forgetting and the settings link', async () => {
  test.skip(process.platform !== 'darwin', 'The voice lab is macOS only');
  test.setTimeout(300_000);
  const root = tempDir('labs');
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '.tessera'), { recursive: true });
  writeFileSync(join(vault, 'Briefing.md'), NOTE);
  const lab = fixtureLab(root);
  const light = fixtureManifestLab(root);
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
    await page.evaluate(() => window.__tessera!.workspace.openFile('Briefing.md'));
    await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 30_000 });
    await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
    const picker = page.getByRole('radiogroup', { name: 'Speech engine' });
    const section = page.getByRole('region', { name: 'Voice lab trial' });
    await expect(picker).toBeVisible();
    // Before a folder is chosen Phonon, which runs in the app window, can run, and the engines with a
    // runtime pack are listed with their parts; nothing is fetched.
    const listed = await page.evaluate(() => window.tesseraNative!.readAloud!.downloadable!());
    expect(listed.find((p) => p.engineId === 'phonon')!.runtime).toBe(true);
    const nano = listed.find((p) => p.engineId === 'kitten-nano')!;
    expect(nano.complete).toBe(false);
    if (nano.supported) expect(nano.runtimeParts!.some((p) => p.name.startsWith('CPython') && !p.installed)).toBe(true);
    else expect(nano.reason).toContain('Not for this Mac');

    // The first folder: its two small engines sit under "Light engines", and a user who never
    // picked an engine gets the fastest steady one.
    await section.getByRole('button', { name: 'Choose folder' }).click();
    await expect(picker.getByText('Light engines', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(picker.locator('[data-engine="lab-phonon"]')).toBeVisible();
    await expect(picker.locator('[data-engine="lab-kokoro"] input[type="radio"]')).toBeChecked();
    await expect(picker.locator('details')).toHaveCount(0);
    const packs = await page.evaluate(() => window.tesseraNative!.readAloud!.downloadable!());
    expect(packs.map((p) => p.engineId).sort()).toEqual(['kitten-mini', 'kitten-nano', 'kokoro', 'phonon', 'pocket', 'supertonic']);
    expect(packs.every((p) => !p.complete && p.presentBytes === 0 && p.sources.length > 0)).toBe(true);
    await expect(picker.locator('[data-engine="phonon"]')).toBeVisible();

    // The second folder, with engines.json.
    await app.evaluate((_electron, dir) => { process.env.TESSERA_TEST_PICK_FOLDER = dir; }, light);
    await section.getByRole('button', { name: 'Add folder' }).click();
    await expect(section.getByText('Voice lab folder (engines.json)')).toBeVisible({ timeout: 15_000 });
    await expect(section.getByText(lab, { exact: true })).toBeVisible();
    await expect(section.getByText(light, { exact: true })).toBeVisible();
    await expect(section.getByText('engines[2]: unknown field "shell"')).toBeVisible();
    await expect(page.locator('[data-engine="fx-refused"]')).toHaveCount(0);

    const fxLight = picker.locator('[data-engine="fx-light"]');
    await expect(fxLight).toBeVisible();
    await expect(fxLight).toContainText('Fixture · Fake · OpenRAIL-M');
    await expect(fxLight).toContainText('Steady · 40x real time, 22x beside a load (lab figures) · 310 MB');
    await expect(fxLight.getByText('Trial only', { exact: true })).toBeVisible();
    await expect(section.locator('[data-engine="fx-light"]')).toContainText('published output must be labeled as machine generated');
    // The steady manifest engine comes first among the light ones.
    await expect(picker.locator('.ra-engine-group:text-is("Light engines") ~ [data-engine]').first()).toHaveAttribute('data-engine', 'fx-light');
    const fxHeavy = picker.locator('[data-engine="fx-heavy"]');
    await expect(fxHeavy).toBeHidden();
    await picker.getByText(/^Experimental, may stutter \(1\)/).click();
    await expect(fxHeavy).toContainText('1.2x real time, 1.1x beside a load (lab figures) · 2.9 GB');
    // The earlier choice stays.
    await expect(picker.locator('[data-engine="lab-kokoro"] input[type="radio"]')).toBeChecked();

    // Choosing the manifest engine starts its helper; forgetting its folder stops it.
    await fxLight.locator('input[type="radio"]').check();
    const pid = await page.evaluate(async () => {
      const ra = window.tesseraNative!.readAloud!;
      await ra.load('fx-light');
      return new Promise<void>((resolve) => {
        const off = ra.onEvent((id, e) => {
          if (id !== 'probe' || (e.type !== 'done' && e.type !== 'error')) return;
          off();
          resolve();
        });
        void ra.synthesize('probe', 'fx-light', 'probe-pid', 'low');
      });
    }).then(() => expect.poll(() => pids().at(-1), { timeout: 10_000 }).toBeTruthy()).then(() => pids().at(-1)!);
    expect(alive(pid)).toBe(true);

    // Measure runs every available engine of both folders against the fake helper.
    const measure = section.getByRole('button', { name: 'Measure', exact: true });
    await measure.click();
    await expect(section.getByRole('button', { name: 'Measuring…' })).toBeVisible();
    await expect(measure).toBeVisible({ timeout: 200_000 });
    await expect.poll(() => page.evaluate(async () => Object.keys((await window.tesseraNative!.readAloud!.voiceLab!()).measured).sort())).toEqual(['fx-heavy', 'fx-light', 'lab-kokoro', 'lab-phonon']);
    expect(alive(pid)).toBe(false);

    // The open settings show this Mac's figures, which replace the lab's.
    await expect(fxLight).toContainText('real time idle');
    await expect(fxLight).not.toContainText('lab figures');

    await fxLight.locator('input[type="radio"]').check();
    await page.evaluate(() => window.tesseraNative!.readAloud!.load('fx-light'));
    const before = pids().length;
    await page.evaluate(async () => {
      const ra = window.tesseraNative!.readAloud!;
      await new Promise<void>((resolve) => {
        const off = ra.onEvent((id, e) => {
          if (id !== 'probe2' || (e.type !== 'done' && e.type !== 'error')) return;
          off();
          resolve();
        });
        void ra.synthesize('probe2', 'fx-light', 'probe-pid', 'low');
      });
    });
    await expect.poll(() => pids().length, { timeout: 10_000 }).toBeGreaterThan(before);
    const running = pids().at(-1)!;
    expect(alive(running)).toBe(true);
    await section.getByRole('button', { name: 'Forget folder' }).nth(1).click();
    await expect(section.getByText(light, { exact: true })).toHaveCount(0);
    await expect.poll(() => alive(running), { timeout: 5000 }).toBe(false);
    await expect(page.locator('[data-engine="fx-light"]')).toHaveCount(0);
    await expect(picker.locator('[data-engine="lab-phonon"]')).toBeVisible();

    // With no folder left, reading with a lab engine points at settings.
    await picker.locator('[data-engine="lab-phonon"] input[type="radio"]').check();
    await section.getByRole('button', { name: 'Forget folder' }).click();
    await expect(section.getByText('No folder chosen')).toBeVisible();
    // The clicked button is gone, so put focus back in the dialog before closing it.
    await picker.locator('input[type="radio"]').first().focus();
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:read-note'));
    const player = page.locator('.ra-player');
    await expect(player).toContainText('Choose the voice lab folder in settings.', { timeout: 20_000 });
    await player.getByRole('button', { name: 'Settings' }).click();
    await expect(picker).toBeVisible();
    await expect(section.getByRole('button', { name: 'Choose folder' })).toBeVisible();
  } finally {
    await app.close();
  }
  for (const p of pids()) await expect.poll(() => alive(p), { timeout: 5000 }).toBe(false);
});
