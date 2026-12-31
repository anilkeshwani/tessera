import { expect, test, type Page } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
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
  // Here and not in its test: the closing snapshot of a turn can run after the pane is idle, so a note
  // written between two turns can be listed on the card of the earlier one.
  writeFileSync(join(vault, 'Long note.md'), Array.from({ length: 40 }, (_, i) => `line ${i + 1}\n`).join(''));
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

test('a write asks first, lists the change and reverts it', async () => {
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
  await changes.getByRole('button', { name: 'Revert all' }).click();
  await page.getByRole('button', { name: 'Revert', exact: true }).click();
  await expect.poll(() => existsSync(join(vault, 'Made by agent.md'))).toBe(false);
});

test('a vault write tool runs once its approval is given', async () => {
  const { page } = ctx;
  await send(page, 'tool: mcp__tessera__create_note {"path":"Made by tool.md","content":"See [[Smoke note]]."}\nsay: created');
  await page.locator('.ag-approval').getByRole('button', { name: 'Allow', exact: true }).click();
  await idle(page);
  expect(readFileSync(join(vault, 'Made by tool.md'), 'utf8')).toContain('[[Smoke note]]');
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

test('Review shows the diff and reverts one hunk', async () => {
  const { page } = ctx;
  const note = join(vault, 'Long note.md');
  await send(page, [
    `tool: Edit {"file_path":"${note}","old_string":"line 2\\n","new_string":"line two\\n"}`,
    `tool: Edit {"file_path":"${note}","old_string":"line 30\\n","new_string":"line thirty\\n"}`,
    'say: edited',
  ].join('\n'));
  for (let i = 0; i < 2; i++) {
    await page.locator('.ag-approval').getByRole('button', { name: 'Allow', exact: true }).click();
  }
  await idle(page);
  const changes = page.locator('.ag-changes').last();
  await expect(changes).toContainText('Long note.md');
  await changes.getByRole('button', { name: /^Review/ }).click();
  await expect(page.locator('.ag-hunk')).toHaveCount(2);
  await shoot(page, ctx.app, 'agent-review');
  await page.locator('.ag-hunk-revert').first().click();
  await expect(page.locator('.ag-hunk')).toHaveCount(1);
  const text = readFileSync(note, 'utf8');
  expect(text).toContain('line 2\n');
  expect(text).toContain('line thirty\n');
});

test('the conversation is saved as a note and reopens from history', async () => {
  const { page } = ctx;
  const folder = join(vault, 'Agent conversations');
  await expect.poll(() => (existsSync(folder) ? readdirSync(folder).length : 0), { timeout: 10_000 }).toBe(1);
  const saved = readFileSync(join(folder, readdirSync(folder)[0]), 'utf8');
  expect(saved).toContain('agent-conversation:');
  expect(saved).toContain('## You');
  expect(saved).toContain('Hello **bold** world');
  await page.evaluate(() => window.__tessera!.commands.execute('agent:new-conversation'));
  await expect(page.locator('.ag-user')).toHaveCount(0);
  await page.locator('.ag-recent', { hasText: 'say: Hel' }).first().click();
  await expect(page.locator('.ag-user').first()).toContainText('say: Hello');
  await send(page, 'say: continued');
  await expect(page.locator('.ag-assistant').last()).toContainText('continued');
  const resumed = readFileSync(log, 'utf8').trim().split('\n').map((l) => {
    const argv = JSON.parse(l).argv as string[];
    return argv.includes('--resume') ? argv[argv.indexOf('--resume') + 1] : null;
  });
  // The reopened conversation continues the CLI session of the first one.
  expect(resumed.at(-1)).toMatch(/^[0-9a-f-]{36}$/);
  expect(resumed.at(-1)).toBe(resumed[1]);
  await idle(page);
  await shoot(page, ctx.app, 'agent-history');
});

test('a symbolic link out of the vault is not followed', async () => {
  const { page } = ctx;
  const outside = tempDir('agent-outside');
  writeFileSync(join(outside, 'secret.md'), 'marmalade\n');
  symlinkSync(outside, join(vault, 'assets-link'));
  await send(page, `tool: Read {"file_path":"${join(vault, 'assets-link/secret.md')}"}\nsay: tried the link`);
  await idle(page);
  await expect(page.locator('.ag-tool').last()).toContainText('Denied');
  await expect(page.locator('.ag-approval')).toHaveCount(0);
});

test('an edit in a dot folder asks even when edits need no approval', async () => {
  const { page } = ctx;
  await page.locator('.ag-mode').click();
  await page.getByRole('menuitemcheckbox', { name: /Edit without asking/ }).click();
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  const target = join(vault, '.obsidian/app.json');
  await send(page, `tool: Write {"file_path":"${target}","content":"{}"}\nsay: wrote config`);
  await page.locator('.ag-approval').getByRole('button', { name: 'Deny' }).click();
  await idle(page);
  expect(existsSync(target) ? readFileSync(target, 'utf8') : '').not.toBe('{}');
});

test('read-only mode offers no tool that changes anything', async () => {
  const { page } = ctx;
  await page.locator('.ag-mode').click();
  await page.getByRole('menuitemcheckbox', { name: /Read only/ }).click();
  await send(page, 'say: reading only');
  await idle(page);
  const last = JSON.parse(readFileSync(log, 'utf8').trim().split('\n').at(-1)!);
  expect(last.argv[last.argv.indexOf('--tools') + 1]).toBe('Read,WebSearch,WebFetch');
});

test.describe('other providers', () => {
  const FAKE_CODEX = join(ROOT, 'tests/fixtures/agent/fake_codex.mjs');

  /** The fixture has no executable bit and no `--version`. */
  function program(fixture: string): string {
    const file = join(tempDir('agent-cli'), 'cli');
    writeFileSync(file, `#!/bin/sh\n[ "$1" = --version ] && echo "9.9.9 (fake)" && exit 0\nexec '${process.execPath}' '${fixture}' "$@"\n`);
    chmodSync(file, 0o755);
    return file;
  }

  /** An empty `codex-api` login in a home folder of its own. */
  function codexApiHome(): string {
    const home = tempDir('agent-home');
    mkdirSync(join(home, '.codex-api'));
    writeFileSync(join(home, '.codex-api/auth.json'), '{}');
    return home;
  }

  for (const [provider, name] of [['codex', 'Codex'], ['codex-api', 'Codex (API key)']] as const) {
    test(`${name} answers after it is chosen in the settings`, async () => {
      const own = makeSmokeVault();
      const settings = join(own, '.tessera/settings.json');
      writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), features: { agent: true } }));
      const launched = await launch({
        vault: own,
        env: { TESSERA_AGENT_CLI: FAKE, TESSERA_AGENT_CLI_CODEX: program(FAKE_CODEX), ...(provider === 'codex-api' ? { HOME: codexApiHome() } : {}) },
      });
      try {
        const { page } = launched;
        await waitForWorkspace(page);
        await page.evaluate(() => window.__tessera!.ui.openSettings('agent'));
        const choice = page.locator('[aria-label="Provider"] .ag-mode-choice').nth(provider === 'codex' ? 1 : 2);
        await expect(choice).toContainText(name);
        await expect(choice).toContainText('Installed, version 9.9.9 (fake)', { timeout: 20_000 });
        await choice.locator('input').check();
        await page.keyboard.press('Escape');
        await page.evaluate(() => window.__tessera!.commands.execute('agent:open'));
        await send(page, 'say: hello');
        await expect(page.locator('.ag-assistant')).toHaveText('hello', { timeout: 20_000 });
        await idle(page);
      } finally {
        await launched.app.close();
      }
    });
  }

  test('Grok answers after it is chosen in the settings', async () => {
    const own = makeSmokeVault();
    const settings = join(own, '.tessera/settings.json');
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), features: { agent: true } }));
    const launched = await launch({
      vault: own,
      env: { TESSERA_AGENT_CLI: FAKE, TESSERA_AGENT_CLI_GROK: program(join(ROOT, 'tests/fixtures/agent/fake_acp.mjs')) },
    });
    try {
      const { page } = launched;
      await waitForWorkspace(page);
      await page.evaluate(() => window.__tessera!.ui.openSettings('agent'));
      const choice = page.locator('[aria-label="Provider"] .ag-mode-choice').nth(3);
      await expect(choice).toContainText('Grok');
      await expect(choice).toContainText('Installed, version 9.9.9 (fake)', { timeout: 20_000 });
      await choice.locator('input').check();
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.__tessera!.commands.execute('agent:open'));
      await send(page, 'say: hello');
      await expect(page.locator('.ag-assistant')).toHaveText('hello', { timeout: 20_000 });
      await idle(page);
    } finally {
      await launched.app.close();
    }
  });
});
