import { expect, test } from '@playwright/test';
import { buildApp, launch, makeSmokeVault, waitForWorkspace, type Launched } from './electron_harness';

test.describe.configure({ mode: 'serial' });

let ctx: Launched;
let supported = false;

type Received = [string, string | undefined];

test.beforeAll(async () => {
  buildApp();
  ctx = await launch({ vault: makeSmokeVault() });
  await waitForWorkspace(ctx.page);
  supported = await ctx.app.evaluate(({ Notification }) => Notification.isSupported());
  await ctx.page.evaluate(() => {
    const w = window as unknown as { __notified: Received[] };
    w.__notified = [];
    window.tesseraNative!.notifications!.onAction((id, action) => w.__notified.push([id, action]));
  });
});

test.afterAll(async () => {
  await ctx?.app.close();
});

const received = () => ctx.page.evaluate(() => (window as unknown as { __notified: Received[] }).__notified);
const simulate = (id: string, index?: number) =>
  ctx.app.evaluate((_electron, a) => (globalThis as unknown as { __tesseraSimulateNotification: (id: string, index?: number) => boolean }).__tesseraSimulateNotification(a.id, a.index), { id, index });

test('notifications: click and action buttons reach the renderer', async () => {
  test.skip(!supported, 'Notification.isSupported() is false in the main process');
  const { page } = ctx;
  const shown = await page.evaluate(() =>
    window.tesseraNative!.notifications!.show({ id: 'task-1', title: 'Task due', body: 'Write the report', actions: [{ id: 'done', label: 'Done' }, { id: 'snooze', label: 'Snooze' }] }),
  );
  expect(shown).toBe(true);
  expect(await simulate('task-1')).toBe(true);
  await expect.poll(received).toEqual([['task-1', undefined]]);
  expect(await simulate('task-1', 0)).toBe(true);
  await expect.poll(received).toEqual([['task-1', undefined], ['task-1', 'done']]);
});

test('notifications: close forgets the notification', async () => {
  test.skip(!supported, 'Notification.isSupported() is false in the main process');
  const { page } = ctx;
  expect(await page.evaluate(() => window.tesseraNative!.notifications!.show({ id: 'task-2', title: 'Another', body: '' }))).toBe(true);
  await page.evaluate(() => window.tesseraNative!.notifications!.close('task-2'));
  expect(await simulate('task-2')).toBe(false);
});

test('notifications: invalid input is rejected', async () => {
  const { page } = ctx;
  const tooLong = await page.evaluate(() => window.tesseraNative!.notifications!.show({ id: 'bad-1', title: 'x'.repeat(5000), body: '' }));
  expect(tooLong).toBe(false);
  const tooMany = await page.evaluate(() =>
    window.tesseraNative!.notifications!.show({ id: 'bad-2', title: 'ok', body: '', actions: [1, 2, 3, 4].map((n) => ({ id: `a${n}`, label: `A${n}` })) }),
  );
  expect(tooMany).toBe(false);
});
