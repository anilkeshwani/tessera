import type { Page } from '@playwright/test';
import { boot, expect, seed, test } from './panes_harness';

// Read aloud with the deterministic test engine (tones with exact timings). Headless Chromium plays
// to a null audio sink, so these specs check player state, highlight and controls, never sound.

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

async function start(page: Page, mode: 'live' | 'reading' = 'live') {
  await page.addInitScript(() => localStorage.setItem('tessera:read-aloud-test-engine', '1'));
  await boot(page);
  await seed(page, { [NOTE]: TEXT });
  await page.evaluate(async ({ note, mode }) => {
    const app = window.__tessera!;
    app.settings.setData('read-aloud', { engine: 'test-tones', rate: 1 });
    const leaf = await app.workspace.openFile(note);
    leaf.patchState({ mode });
  }, { note: NOTE, mode });
  // The feature loads after startup; its commands exist once it has.
  await page.waitForFunction(() => !!window.__tessera!.commands.get('read-aloud:read-note'), null, { timeout: 15_000 });
}

const run = (page: Page, id: string) => page.evaluate((c) => window.__tessera!.commands.execute(c), id);
const player = (page: Page) => page.locator('.ra-player');
const count = (page: Page) => page.locator('.ra-player .ra-count');

test.describe('read aloud', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop layout');

  test('reads a note with the player, highlight and controls', async ({ app: page }) => {
    await start(page);
    await expect(player(page)).toHaveCount(0);
    await run(page, 'read-aloud:read-note');
    await expect(player(page)).toBeVisible({ timeout: 10_000 });
    await expect(player(page)).toHaveAttribute('data-status', 'playing', { timeout: 10_000 });
    // The heading is the first unit; the editor marks it.
    await expect(page.locator('.cm-content .ra-sentence').first()).toContainText('Northlight Robotics');
    await expect(count(page)).toHaveText(/^\d+\/9$/);
    // Playback moves on by itself.
    await expect(count(page)).not.toHaveText('1/9', { timeout: 5_000 });

    await page.getByRole('button', { name: 'Pause' }).click();
    await expect(player(page)).toHaveAttribute('data-status', 'paused');
    const paused = await count(page).textContent();
    await page.waitForTimeout(600);
    await expect(count(page)).toHaveText(paused!);

    await page.getByRole('button', { name: 'Next sentence' }).click();
    const n = Number(paused!.split('/')[0]) + 1;
    await expect(count(page)).toHaveText(`${n}/9`);
    await expect(page.locator('.cm-content .ra-sentence')).toHaveCount(1);

    await page.getByRole('button', { name: 'Resume' }).click();
    await expect(player(page)).toHaveAttribute('data-status', 'playing');

    // Speed menu.
    await page.locator('.ra-rate').click();
    await page.locator('.menu-item', { hasText: '1.5×' }).click();
    await expect(page.locator('.ra-rate')).toHaveText('1.5×');

    // Status bar item shrinks and restores the player.
    await page.getByRole('button', { name: 'Shrink to the status bar' }).click();
    await expect(player(page)).toHaveCount(0);
    await page.locator('.ra-status').click();
    await expect(player(page)).toBeVisible();

    await page.getByRole('button', { name: 'Stop reading' }).click();
    await expect(player(page)).toHaveCount(0);
    await expect(page.locator('.ra-status')).toHaveCount(0);
    await expect(page.locator('.cm-content .ra-sentence')).toHaveCount(0);
  });

  test('highlights in reading view and jumps to a clicked sentence', async ({ app: page }) => {
    await start(page, 'reading');
    await run(page, 'read-aloud:read-note');
    await expect(player(page)).toHaveAttribute('data-status', 'playing', { timeout: 10_000 });
    const highlighted = () =>
      page.evaluate(() => {
        const h = CSS.highlights.get('read-aloud');
        return h ? [...h].map((r) => (r as Range).toString()) : [];
      });
    await expect.poll(highlighted).toHaveLength(1);
    await page.getByRole('button', { name: 'Pause' }).click();
    await page.locator('.md-rendered li', { hasText: 'A rival launched' }).click();
    await expect(count(page)).toHaveText('8/9');
    await expect.poll(highlighted).toEqual(['A rival launched a cheaper arm.']);
  });

  test('keeps the sentence highlighted when the note is edited above it', async ({ app: page }) => {
    await start(page);
    await run(page, 'read-aloud:read-note');
    await expect(player(page)).toHaveAttribute('data-status', 'playing', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Pause' }).click();
    // Go to "The board meets on Tuesday."
    for (let i = 0; i < 6 && (await count(page).textContent()) !== '4/9'; i++) {
      const [cur] = (await count(page).textContent())!.split('/').map(Number);
      await page.getByRole('button', { name: cur < 4 ? 'Next sentence' : 'Previous sentence' }).click();
    }
    await expect(count(page)).toHaveText('4/9');
    await expect(page.locator('.cm-content .ra-sentence')).toHaveText('The board meets on Tuesday.');
    await page.evaluate(() => {
      const ed = window.__tessera!.workspace.activeEditor()!;
      ed.replaceRange('An added opening paragraph.\n\n', { line: 2, ch: 0 });
    });
    await expect(count(page)).toHaveText('5/10', { timeout: 5_000 });
    await expect(page.locator('.cm-content .ra-sentence')).toHaveText('The board meets on Tuesday.');
  });

  test('keeps reading in another tab and jumps back to the note', async ({ app: page }) => {
    await start(page);
    await seed(page, { 'Other.md': '# Other\n\nUnrelated text.\n' });
    await run(page, 'read-aloud:read-note');
    await expect(player(page)).toHaveAttribute('data-status', 'playing', { timeout: 10_000 });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Other.md', { target: 'tab' }));
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Other.md');
    const at = await count(page).textContent();
    await expect(count(page)).not.toHaveText(at!, { timeout: 5_000 });
    await expect(player(page)).toHaveAttribute('data-status', 'playing');
    await expect(page.locator('.ra-title')).toContainText('Briefing');
    await page.locator('.ra-title').click();
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toBe('Briefing.md');
    await expect(page.locator('.cm-content .ra-sentence')).toHaveCount(1);
  });

  test('settings list engines and save choices', async ({ app: page }) => {
    await start(page);
    await page.evaluate(() => window.__tessera!.ui.openSettings('read-aloud'));
    const engines = page.locator('.ra-engine');
    await expect(engines.filter({ hasText: 'Test tones' })).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator('.ra-engine.is-selected')).toContainText('Test tones');
    await page.getByRole('switch', { name: 'Highlight the sentence' }).click();
    await page.getByRole('switch', { name: 'Rate voices while listening' }).click();
    await page.getByRole('slider', { name: 'Volume' }).focus();
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowLeft');
    const saved = await page.evaluate(() => window.__tessera!.settings.data<{ highlight: boolean; trial: boolean; volume: number }>('read-aloud', { highlight: true, trial: false, volume: 1 }));
    expect(saved).toMatchObject({ highlight: false, trial: true, volume: 0.6 });
  });

  test('engine trial: rate a voice and export the ratings as a note', async ({ app: page }) => {
    await start(page);
    await page.evaluate(() => window.__tessera!.settings.setData('read-aloud', { engine: 'test-tones', trial: true }));
    await run(page, 'read-aloud:read-note');
    await expect(player(page)).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Rate this voice' }).click();
    await page.getByRole('radio', { name: '4 of 5' }).click();
    await page.locator('.ra-rating-note').fill('Clear on numbers.');
    await page.getByRole('button', { name: 'Save rating' }).click();
    await run(page, 'read-aloud:export-ratings');
    await expect.poll(() => page.evaluate(() => window.__tessera!.workspace.activeFile())).toMatch(/^Read aloud trial \d{4}-\d{2}-\d{2}\.md$/);
    const text = await page.evaluate(() => window.__tessera!.vault.read(window.__tessera!.workspace.activeFile()!));
    expect(text).toContain('### Test tones');
    expect(text).toContain('| Tone A | 1 | 4.0 |');
    expect(text).toMatch(/Test tones, Tone A: ★★★★☆, sentence, 1x/);
    expect(text).toContain('Clear on numbers.');
    // The trial records the setup, never which note was being read.
    expect(text).not.toContain('Briefing');
  });

  test('keyboard: the player is a toolbar with labeled buttons', async ({ app: page }) => {
    await start(page);
    await run(page, 'read-aloud:read-note');
    await expect(player(page)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('toolbar', { name: 'Read aloud' })).toBeVisible();
    await page.getByRole('button', { name: 'Pause' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByRole('button', { name: 'Next sentence' })).toBeFocused();
    await page.keyboard.press('=');
    await expect(page.locator('.ra-rate')).toHaveText('1.1×');
    await expect(page.getByRole('progressbar', { name: 'Progress through the note' })).toHaveAttribute('aria-valuetext', /Sentence \d+ of 9/);
    // Stopping removes the player; focus returns to the note.
    await page.getByRole('button', { name: 'Stop reading' }).focus();
    await page.keyboard.press('Enter');
    await expect(player(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.cm-editor'))).toBe(true);
  });
});
