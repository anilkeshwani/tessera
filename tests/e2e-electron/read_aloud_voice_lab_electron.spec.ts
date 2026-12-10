import { test, expect, _electron as electron } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, ROOT, tempDir, waitForWorkspace } from './electron_harness';
import { fixtureLab, LAB_TEST_ENV } from './read_aloud_lab_fixture';

// The voice lab trial in the desktop app with a fixture lab: its "Python" runs the fake helper, so
// the real path (folder choice, layout check, sandbox, restart, release on quit) runs without models.

const NOTE = '# Northlight briefing\n\nNorthlight builds warehouse arms. Revenue grew in the third quarter.\n\n- Motors are scarce.\n- A rival cut prices.\n';

test.beforeAll(() => buildApp());

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('runs voice lab engines from a chosen folder and leaves no helper behind', async () => {
  test.skip(process.platform !== 'darwin', 'The voice lab is macOS only');
  test.setTimeout(180_000);
  const root = tempDir('voice-lab');
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '.tessera'), { recursive: true });
  writeFileSync(join(vault, 'Briefing.md'), NOTE);
  const lab = fixtureLab(root);
  const app = await electron.launch({
    args: [process.env.TESSERA_ELECTRON_ENTRY ?? ROOT, `--user-data-dir=${join(root, 'user-data')}`],
    env: { ...process.env, ...LAB_TEST_ENV, TESSERA_TEST_VAULT: vault, TESSERA_TEST_PICK_FOLDER: lab },
    timeout: 60_000,
  });
  const stdout: string[] = [];
  app.process().stdout?.on('data', (d: Buffer) => stdout.push(...d.toString().split('\n')));
  const requests: string[] = [];
  app.context().on('request', (r) => {
    if (/^(https?|wss?):/.test(r.url())) requests.push(r.url());
  });
  const pids = () => stdout.flatMap((l) => /\[read-aloud\] pid:(\d+)/.exec(l)?.[1] ?? []).map(Number);
  try {
    const page = await app.firstWindow();
    await waitForWorkspace(page);
    await page.evaluate(() => window.__tessera!.workspace.openFile('Briefing.md'));
    await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 30_000 });

    const status = await page.evaluate(async () => {
      const ra = window.tesseraNative!.readAloud!;
      const before = await ra.voiceLab!();
      const after = await ra.chooseVoiceLab!();
      return { before: before.folders, valid: after.labs[0]?.valid, engines: after.engines, list: await ra.engines() };
    });
    expect(status.before).toEqual([]);
    expect(status.valid).toBe(true);
    expect(status.engines['lab-phonon']).toMatchObject({ available: true, bytes: 2000 });
    expect(status.engines['lab-ming']).toMatchObject({ available: false, problem: 'Model folder missing: models/ming-3.0-tts-0.5b-bf16' });
    expect(status.list).toEqual(expect.arrayContaining(['lab-phonon', 'lab-kokoro']));
    expect(status.list).not.toContain('lab-ming');

    // A synthesis through the sandboxed helper, then a crash, which the next load recovers from.
    const run = await page.evaluate(async () => {
      const ra = window.tesseraNative!.readAloud!;
      const once = (rid: string, engine: string, text: string) => new Promise<{ samples: number; error: string }>((resolve) => {
        const got = { samples: 0, error: '' };
        const off = ra.onEvent((id, e) => {
          if (id !== rid) return;
          if (e.type === 'audio') got.samples += e.samples.length;
          if (e.type === 'error') got.error = e.message;
          if (e.type === 'done' || e.type === 'error') {
            off();
            resolve(got);
          }
        });
        ra.synthesize(rid, engine, text, 'low').catch((err: Error) => {
          off();
          resolve({ samples: 0, error: err.message });
        });
      });
      await ra.load('lab-phonon');
      const first = await once('v1', 'lab-phonon', 'Three short words');
      const crash = await once('v2', 'lab-phonon', 'crash');
      await ra.load('lab-phonon');
      const again = await once('v3', 'lab-phonon', 'Two words');
      // Switching engine stops the first helper.
      await ra.load('lab-kokoro');
      return { first, crash, again };
    });
    expect(run.first).toEqual({ samples: 3 * 800, error: '' });
    expect(run.crash.error).toBe('Voice engine stopped; restarting');
    expect(run.again).toEqual({ samples: 2 * 800, error: '' });
    await expect.poll(() => pids().length).toBeGreaterThanOrEqual(3);
    const [first, second] = pids();
    expect(alive(first)).toBe(false);
    await expect.poll(() => alive(second), { timeout: 5000 }).toBe(false);

    // The player reads the note with a lab engine.
    await page.evaluate(() => window.__tessera!.settings.setData('read-aloud', { engine: 'lab-phonon', rate: 1 }));
    await page.evaluate(() => window.__tessera!.commands.execute('read-aloud:read-note'));
    const player = page.locator('.ra-player');
    await expect(player).toHaveAttribute('data-status', 'playing', { timeout: 20_000 }).catch(async (err) => {
      // The main process log and the player's own message explain a stalled start.
      console.log(stdout.filter((l) => l.includes('read-aloud')).join('\n'));
      console.log('player:', await page.locator('.ra-left').textContent().catch(() => '(none)'));
      throw err;
    });
    // The first read creates the player while its engine list is still on its way; it must not fall
    // back to the system voices, which also play in the VM and would hide the failure.
    await expect(player.locator('.ra-voice')).toHaveAttribute('title', /^Phonon 31M English:/);
    await expect.poll(() => pids().length).toBe(4);
    await expect(page.locator('.ra-count')).not.toHaveText('1/5', { timeout: 15_000 });

    expect(requests).toEqual([]);
  } finally {
    await app.close();
  }
  // Quitting stops every helper process.
  for (const pid of pids()) await expect.poll(() => alive(pid), { timeout: 5000 }).toBe(false);
});
