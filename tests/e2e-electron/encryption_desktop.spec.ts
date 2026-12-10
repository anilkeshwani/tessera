import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';

// Locking a folder in the desktop app, and the main-process half of the write guard
// (docs/ENCRYPTION_FORMAT.md, "The write guard"): a symlink must not lead plaintext into a lock.

const PASSWORD = 'violet anchor mosaic thunder 42';
const SECRET = 'Zebraplaintext4417';

let vault: string;
let ctx: Launched;

/** Every file under `dir`, dot files included, with its text. */
function disk(dir: string, rel = ''): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) out.push(...disk(dir, p));
    else out.push({ path: p, text: readFileSync(join(dir, p), 'latin1') });
  }
  return out;
}

test.beforeAll(async () => {
  buildApp();
  vault = tempDir('enc');
  mkdirSync(join(vault, 'Private'));
  writeFileSync(join(vault, 'Private', 'Plan.md'), `# Plan\n\n${SECRET} plan\n`);
  writeFileSync(join(vault, 'Start.md'), '# Start\n');
  symlinkSync(join(vault, 'Private'), join(vault, 'Link'));
  ctx = await launch({ vault });
  await waitForWorkspace(ctx.page);
});

test.afterAll(async () => {
  await ctx?.app.close();
});

test('locks a folder on disk and refuses plaintext through a symlink into it', async () => {
  test.setTimeout(180_000);
  const page = ctx.page;
  await page.locator('.fx-row[data-path="Private"]').click({ button: 'right' });
  await page.locator('.menu-item, .sheet-row').filter({ hasText: 'Lock folder…' }).first().click();
  const dialog = page.locator('[data-testid=encryption-setup]');
  await dialog.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await dialog.getByLabel('Repeat password').fill(PASSWORD);
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByTestId('recovery-key')).toContainText('AGE-SECRET-KEY-PQ-1', { timeout: 30_000 });
  await page.getByText('I stored the recovery key somewhere safe').click();
  await page.getByRole('button', { name: /Encrypt 1 file/ }).click();
  await expect(page.getByTestId('encryption-summary')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('encryption-summary').getByRole('button', { name: 'Done' }).click();

  await expect.poll(() => disk(vault).map((f) => f.path).filter((p) => p.startsWith('Private/')).sort()).toEqual(['Private/.tessera-key.age', 'Private/.tessera-lock', 'Private/Plan.md.age']);
  expect(disk(vault).filter((f) => f.text.includes(SECRET))).toEqual([]);

  // Through the vault, a note in the unlocked folder is written encrypted.
  await page.evaluate((s) => window.__tessera!.vault.create('Private/New.md', `${s} new`), SECRET);
  // Through the symlink the renderer sees a folder outside every lock; the main process refuses.
  const viaLink = await page.evaluate(async (s) => {
    const app = window.__tessera!;
    const out: string[] = [];
    for (const run of [() => app.vault.create('Link/Leak.md', `${s} leak`), () => app.fs.writeText('Link/Leak2.md', `${s} leak2`), () => app.fs.mkdir('Link/Sub')]) {
      try {
        await run();
        out.push('written');
      } catch (err) {
        out.push(String(err));
      }
    }
    return out;
  }, SECRET);
  for (const r of viaLink) expect(r).toMatch(/symlink or another spelling into a locked folder or note/);

  const after = disk(vault);
  expect(after.filter((f) => f.text.includes(SECRET))).toEqual([]);
  expect(after.map((f) => f.path).filter((p) => p.startsWith('Private/')).sort()).toEqual(['Private/.tessera-key.age', 'Private/.tessera-lock', 'Private/New.md.age', 'Private/Plan.md.age']);
});
