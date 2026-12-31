import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp, launch, makeSmokeVault, ROOT, shoot, tempDir, waitForWorkspace, type Launched } from './electron_harness';

test.describe.configure({ mode: 'serial' });

const FAKE = join(ROOT, 'tests/fixtures/agent/fake_claude.mjs');
let vault: string;
let ctx: Launched;
let log: string;

async function send(page: Page, text: string): Promise<void> {
  const input = page.locator('.ag-input');
  await input.click();
  await input.fill(text);
  await input.press('Enter');
}

const idle = (page: Page) => expect(page.locator('.ag-send')).toHaveText(/Send/, { timeout: 20_000 });

test.beforeAll(async () => {
  buildApp();
  vault = makeSmokeVault();
  const settings = join(vault, '.tessera/settings.json');
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), features: { agent: true } }));
  writeFileSync(join(vault, 'Linker.md'), 'See [[Smoke note]] for details.\n');
  log = join(tempDir('agent-log'), 'argv.jsonl');
  ctx = await launch({ vault, env: { TESSERA_AGENT_CLI: FAKE, FAKE_CLAUDE_LOG: log } });
  await waitForWorkspace(ctx.page);
  await ctx.page.evaluate(() => window.__tessera!.commands.execute('agent:open'));
  await expect(ctx.page.locator('.ag-input')).toBeVisible();
});

test.afterAll(async () => {
  await ctx?.app.close();
});

test('a message streams an answer rendered as Markdown', async () => {
  const { page } = ctx;
  await send(page, 'say: Hello **bold** world');
  await expect(page.locator('.ag-assistant strong')).toHaveText('bold');
  await idle(page);
  const start = JSON.parse(readFileSync(log, 'utf8').trim().split('\n')[0]);
  expect(start.argv).toContain('--strict-mcp-config');
  expect(start.argv[start.argv.indexOf('--setting-sources') + 1]).toBe('');
  expect(start.argv[start.argv.indexOf('--tools') + 1]).toBe('Read,Edit,Write,WebSearch,WebFetch');
  await shoot(page, ctx.app, 'agent-answer');
});

test('a vault tool answers from the index', async () => {
  const { page } = ctx;
  await send(page, 'tool: mcp__tessera__get_backlinks {"path":"Smoke note.md"}\nsay: done');
  await idle(page);
  const row = page.locator('.ag-tool').last();
  await row.locator('.ag-tool-head').click();
  await expect(row).toContainText('Linker.md');
});

test('a write asks first, lists the change and restores it', async () => {
  const { page } = ctx;
  await send(page, `tool: Write {"file_path":"${join(vault, 'Made by agent.md')}","content":"# Made\\n"}\nsay: wrote it`);
  const card = page.locator('.ag-approval');
  await expect(card).toBeVisible();
  expect(existsSync(join(vault, 'Made by agent.md'))).toBe(false);
  await shoot(page, ctx.app, 'agent-approval');
  await card.getByRole('button', { name: 'Allow', exact: true }).click();
  await idle(page);
  expect(readFileSync(join(vault, 'Made by agent.md'), 'utf8')).toBe('# Made\n');
  const changes = page.locator('.ag-changes').last();
  await expect(changes).toContainText('Made by agent.md');
  await shoot(page, ctx.app, 'agent-changes');
  await changes.getByRole('button', { name: /Restore all/ }).click();
  await page.getByRole('button', { name: /Restore/ }).last().click();
  await expect.poll(() => existsSync(join(vault, 'Made by agent.md'))).toBe(false);
});

test('a denied edit leaves the note alone', async () => {
  const { page } = ctx;
  await send(page, `tool: Edit {"file_path":"${join(vault, 'Smoke note.md')}","old_string":"Original","new_string":"Changed"}\nsay: tried`);
  await page.locator('.ag-approval').getByRole('button', { name: 'Deny' }).click();
  await idle(page);
  expect(readFileSync(join(vault, 'Smoke note.md'), 'utf8')).toContain('Original body.');
});

test('Stop ends a turn that never answers', async () => {
  const { page } = ctx;
  await send(page, 'hang');
  // Once the message is written the CLI has the turn, so only the watchdog can end it.
  await expect(page.locator('.ag-activity')).toContainText('Thinking');
  const started = Date.now();
  await page.locator('.ag-send').click();
  await expect(page.locator('.ag-send')).toHaveText(/Stopping/);
  await idle(page);
  expect(Date.now() - started).toBeGreaterThan(4000);
  await send(page, 'say: back again');
  await expect(page.locator('.ag-assistant').last()).toContainText('back again');
  await idle(page);
});
