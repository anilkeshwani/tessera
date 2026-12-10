import type { Page } from '@playwright/test';
import { boot, expect, reveal, seed, test } from './panes_harness';

const pad = (n: number) => String(n).padStart(2, '0');
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

async function text(page: Page, path: string): Promise<string> {
  return page.evaluate((p) => window.__tessera!.vault.read(p), path);
}

/** A fake Notification that records what the app shows and starts with permission undecided. */
async function stubNotifications(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __shown: { title: string; body: string; tag?: string; click: () => void }[]; __asked: number };
    w.__shown = [];
    w.__asked = 0;
    class FakeNotification {
      static permission: NotificationPermission = 'default';
      static async requestPermission(): Promise<NotificationPermission> {
        w.__asked++;
        FakeNotification.permission = 'granted';
        return 'granted';
      }
      onclick: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(title: string, opts: NotificationOptions = {}) {
        w.__shown.push({ title, body: opts.body ?? '', tag: opts.tag, click: () => this.onclick?.() });
      }
      close() {
        this.onclose?.();
      }
    }
    (window as unknown as { Notification: unknown }).Notification = FakeNotification;
  });
}

test.describe('task reminders', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('fires while open, files missed ones and asks only when a reminder is set', async ({ app: page }) => {
    await stubNotifications(page);
    await boot(page);
    const now = new Date();
    const recent = new Date(now.getTime() - 2 * 60_000);
    const old = new Date(now.getTime() - 90 * 60_000);
    await seed(page, {
      'Tasks/Remind.md': `# Remind\n\n- [ ] Call the plumber ⏰ ${day(recent)} ${clock(recent)}\n- [ ] Return the ladder ⏰ ${day(old)} ${clock(old)}\n- [ ] Plain task\n`,
    });
    // Nothing asked for permission at startup.
    expect(await page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(0);

    // The scheduler writes its record once the feature has loaded.
    await page.waitForFunction(() => Object.keys(localStorage).some((k) => k.startsWith('tessera:tasks-reminders:')));
    // Keyed by the vault's registry id, since two vaults can share a folder name.
    expect(await page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith('tessera:tasks-reminders:')))).toMatch(/^tessera:tasks-reminders:opfs:id:/);
    // Pretend the app last looked two hours ago, then wake it.
    await page.evaluate((since) => {
      localStorage.setItem(Object.keys(localStorage).find((k) => k.startsWith('tessera:tasks-reminders:'))!, JSON.stringify({ lastCheck: since, fired: [], missed: [], snoozed: [] }));
      Object.assign(Notification, { permission: 'granted' });
      window.dispatchEvent(new Event('focus'));
    }, now.getTime() - 2 * 3600_000);

    await expect.poll(() => page.evaluate(() => (window as unknown as { __shown: { title: string }[] }).__shown.map((n) => n.title))).toEqual(['Call the plumber']);
    const missed = page.locator('.tk-status-dot');
    await expect(missed).toContainText('1 missed');
    await missed.click();
    const inbox = page.locator('.tk-inbox-pop');
    await expect(inbox.locator('.tk-inbox-title')).toHaveText(['Return the ladder']);
    await inbox.getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => text(page, 'Tasks/Remind.md')).toMatch(/- \[x\] Return the ladder .*✅/);

    // Clicking the notification opens the note at the task.
    await page.evaluate(() => (window as unknown as { __shown: { click: () => void }[] }).__shown[0].click());
    await expect(page.locator('.cm-content').first()).toContainText('Call the plumber');
  });

  test('setting a reminder asks for permission once', async ({ app: page }) => {
    await stubNotifications(page);
    await boot(page);
    await seed(page, { 'Tasks/Ask.md': '# Ask\n\n- [ ] Feed the cat\n' });
    await reveal(page, 'tasks');
    const pane = page.locator('.tk-pane');
    await pane.locator('.tk-view[data-view=nodate]').click();
    await pane.getByPlaceholder('Filter tasks').fill('Feed the cat');
    await pane.locator('.tk-row', { hasText: 'Feed the cat' }).locator('.tk-when').click();
    await page.locator('.tk-date-pop .tk-phrase').fill('tomorrow 8am');
    await page.locator('.tk-date-pop .tk-phrase').press('Enter');
    await expect.poll(() => text(page, 'Tasks/Ask.md')).toMatch(/Feed the cat ⏰ 08:00 \u{1F4C5} \d{4}-\d{2}-\d{2}|Feed the cat .*⏰/u);
    await expect.poll(() => page.evaluate(() => (window as unknown as { __asked: number }).__asked)).toBe(1);
  });

  test('reading view and rendered callouts complete repeating tasks', async ({ app: page }) => {
    await boot(page);
    const today = day(new Date());
    const next = new Date();
    next.setDate(next.getDate() + 1);
    await seed(page, {
      'Tasks/Read.md': `# Read\n\n- [ ] Stretch \u{1F501} every day \u{1F4C5} ${today}\n\n> [!todo] Soon\n> - [ ] Book the hall \u{1F4C5} ${today}\n`,
    });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Tasks/Read.md'));
    // The callout renders as a block in live preview; its checkbox goes through the editor.
    await page.locator('.lp-rendered-body .task-list-item', { hasText: 'Book the hall' }).locator('input').click();
    await expect.poll(() => text(page, 'Tasks/Read.md')).toContain(`> - [x] Book the hall \u{1F4C5} ${today} ✅ ${today}`);

    await page.evaluate(() => window.__tessera!.commands.execute('editor:toggle-reading'));
    const item = page.locator('.md-reading .task-list-item', { hasText: 'Stretch' }).first();
    await item.locator('input').click();
    await expect.poll(() => text(page, 'Tasks/Read.md')).toContain(`- [ ] Stretch \u{1F501} every day \u{1F4C5} ${day(next)}\n- [x] Stretch \u{1F501} every day \u{1F4C5} ${today} ✅ ${today}`);
  });
});
