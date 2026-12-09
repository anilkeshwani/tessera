import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed, test } from './panes_harness';
import { closeOverlays, pickTheme } from './skin_acceptance_support';

// Screens of every task surface in each skin and scheme, for review. Writes only when TASKS_SHOTS_DIR is set.
const DIR = process.env.TASKS_SHOTS_DIR;
const SKINS = ['', 'builtin:editorial', 'builtin:instrument', 'builtin:mosaic'] as const;

const pad = (n: number) => String(n).padStart(2, '0');
const key = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const NOTE = `# Harbor cleanup

- [ ] Haul nets to the skip ⏫ \u{1F4C5} ${key(0)}
  - [x] Borrow the cart
  - [ ] Ask the harbor master
- [ ] Repaint the bench \u{1F53C} \u{1F4C5} ${key(-2)}
- [ ] Sweep the jetty \u{1F501} every week on Saturday ⏰ 08:00 \u{1F4C5} ${key(1)}
- [/] Draft the volunteer rota \u{1F4C5} ${key(3)}
- [ ] Order gloves [due:: ${key(5)}] [priority:: low]
- [ ] Count the buoys
- [x] Book the van ✅ ${key(-1)}

\`\`\`tasks
not done
path includes Harbor
group by due
\`\`\`
`;

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${DIR}/${name}.png` });
}

for (const skin of SKINS) {
  for (const scheme of ['light', 'dark'] as const) {
    const tag = `${skin ? skin.slice(8) : 'default'}-${scheme}`;
    test(`task surfaces: ${tag}`, async ({ app: page }) => {
      test.skip(!DIR, 'set TASKS_SHOTS_DIR to write screenshots');
      test.setTimeout(90_000);
      await page.emulateMedia({ colorScheme: scheme });
      await boot(page);
      if (skin) await pickTheme(page, skin);
      await page.evaluate((s) => window.__tessera!.settings.set('appearance', 'theme', s), scheme);
      await seed(page, { 'Harbor cleanup.md': NOTE });
      await page.evaluate(() => window.__tessera!.workspace.openFile('Harbor cleanup.md'));
      await reveal(page, 'tasks');
      const pane = page.locator('.tk-pane');
      await pane.getByPlaceholder('Filter tasks').fill('Harbor');
      await pane.locator('.tk-view[data-view=upcoming]').click();
      await expect(pane.locator('.tk-row').first()).toBeVisible({ timeout: 10_000 });
      await pane.locator('.tk-view[data-view=today]').click();
      await expect(page.locator('.tk-chip').first()).toBeVisible();
      await shot(page, `${tag}-1-editor-and-pane`);

      // Suggestions under the trigger.
      await page.locator('.cm-line', { hasText: 'Count the buoys' }).click();
      await page.keyboard.press('End');
      await page.keyboard.type(' @fri');
      await expect(page.locator('.tk-suggest')).toBeVisible();
      await shot(page, `${tag}-2-suggest`);
      await page.keyboard.press('Escape');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');
      await page.keyboard.press('Backspace');

      // Date picker from the pane, then the status menu.
      await pane.locator('.tk-row', { hasText: 'Haul nets' }).locator('.tk-when').click();
      await expect(page.locator('.tk-date-pop')).toBeVisible();
      await shot(page, `${tag}-3-date-picker`);
      await page.keyboard.press('Escape');
      await pane.locator('.tk-row', { hasText: 'Haul nets' }).locator('.tk-check').click({ button: 'right' });
      await expect(page.locator('.tk-status-pop')).toBeVisible();
      await shot(page, `${tag}-4-status-menu`);
      await page.keyboard.press('Escape');

      // Upcoming with a multi-selection and the bulk bar.
      await pane.locator('.tk-view[data-view=upcoming]').click();
      const rows = pane.locator('.tk-row .tk-title');
      await rows.nth(0).click({ modifiers: ['Shift'] });
      await rows.nth(1).click({ modifiers: ['Shift'] });
      await expect(pane.locator('.tk-bulk')).toBeVisible();
      await shot(page, `${tag}-5-upcoming-bulk`);

      // The query block in reading view, and the missed reminders list.
      await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
      await expect(page.locator('.md-reading .tk-block')).toBeVisible();
      await page.evaluate((since) => {
        const fs = window.__tessera!.fs;
        const at = since + 60_000;
        localStorage.setItem(`tessera:tasks-reminders:${fs.kind}:${fs.name}`, JSON.stringify({
          lastCheck: Date.now(), fired: [], snoozed: [],
          missed: [{ key: 'a', at, path: 'Harbor cleanup.md', line: 6, text: 'Sweep the jetty' }, { key: 'b', at: at + 3600_000, path: 'Harbor cleanup.md', line: 5, text: 'Repaint the bench' }],
        }));
        window.dispatchEvent(new Event('focus'));
      }, Date.now() - 20 * 3600_000);
      await page.locator('.tk-status-dot').click();
      await expect(page.locator('.tk-inbox-pop')).toBeVisible();
      await shot(page, `${tag}-6-block-and-inbox`);
      await page.keyboard.press('Escape');

      await page.evaluate(() => window.__tessera!.ui.openSettings('tasks'));
      await expect(page.getByText('Field style')).toBeVisible();
      await shot(page, `${tag}-7-settings`);
      await closeOverlays(page);
    });
  }
}
