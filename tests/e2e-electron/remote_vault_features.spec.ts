import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { buildApp, launch, ROOT, seedVaultTheme, tempDir, waitForWorkspace, type Launched } from './electron_harness';
import * as S from './remote_vault_parity_scenarios';
import type { Facts, Io, Kind } from './remote_vault_parity_scenarios';

/**
 * Parity of local and remote vaults. The same scenarios run twice, once on a vault folder opened as a
 * local vault and once on a copy of it opened as a remote vault through the TESSERA_REMOTE_TEST_LOCAL
 * seam (the server runs on this machine through a local shell), each with its own app instance and
 * profile. Both vaults come from `scripts/generate_remote_test_vault.mjs`. Values the scenarios return
 * are written to a file per kind and compared in the last describe.
 *
 * The describes do not use serial mode: every test works on notes of its own, so one failure leaves the
 * rest of the kind running (Playwright restarts the worker and opens a fresh vault copy).
 * Set TESSERA_SKIP_BUILD=1 when `dist/` and `dist-electron/` are already built, as the VM script does.
 */

test.skip(!!process.env.TESSERA_APP_BINARY, 'the remote test seam exists only in an unpackaged app');
// A click on an element that never becomes actionable would otherwise wait for the whole test timeout.
test.use({ actionTimeout: 15_000 });

const GENERATOR = join(ROOT, 'scripts/generate_remote_test_vault.mjs');
const HOST = 'tessera-test-host';
const VAULT_NAME = 'Northlight';
const facts: Facts = JSON.parse(execFileSync('node', [GENERATOR, '--facts'], { encoding: 'utf8' }));

// Throwaway repositories only: no global or system git config and a fictional identity.
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Mara Okafor',
  GIT_AUTHOR_EMAIL: 'mara@northlight.example',
  GIT_COMMITTER_NAME: 'Mara Okafor',
  GIT_COMMITTER_EMAIL: 'mara@northlight.example',
  GIT_TERMINAL_PROMPT: '0',
};
/** Subject of the latest commit, or '' while the repository has none. */
const lastSubject = (cwd: string) => {
  try { return git(cwd, 'log', '-1', '--format=%s'); } catch { return ''; }
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' }).trim();

// ---- Values recorded per kind -----------------------------------------------------------------------
// A failure restarts Playwright's worker, which would lose module state, so the values live in a file
// keyed by the runner's process id (stable across worker restarts).

const recordFile = (kind: Kind) => join(tmpdir(), `tessera-parity-${process.ppid}-${kind}.json`);
const readRecords = (kind: Kind): Record<string, unknown> => (existsSync(recordFile(kind)) ? JSON.parse(readFileSync(recordFile(kind), 'utf8')) : {});
function record(kind: Kind, key: string, value: unknown): void {
  writeFileSync(recordFile(kind), JSON.stringify({ ...readRecords(kind), [key]: value ?? null }));
}

// ---- A session: one app instance on one vault copy ---------------------------------------------------

interface Session {
  kind: Kind;
  root: string;
  vault: string;
  userData: string;
  env: Record<string, string>;
  ctx: Launched;
  io: Io;
  /** Renderer errors collected so far, from earlier app instances too. */
  errors: string[];
  /** Index into `ctx.logs` of the first line not yet collected. */
  logStart: number;
}

let built = false;
function buildOnce(): void {
  if (built) return;
  buildApp();
  built = true;
}

function nodeIo(kind: Kind, vault: string): Io {
  const abs = (rel: string) => join(vault, rel);
  const walk = (dir: string, out: string[]) => {
    for (const name of readdirSync(dir)) {
      if (name.startsWith('.')) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else out.push(p.slice(vault.length + 1));
    }
    return out;
  };
  return {
    kind,
    read: async (rel) => (existsSync(abs(rel)) ? readFileSync(abs(rel), 'utf8') : ''),
    readBytes: async (rel) => (existsSync(abs(rel)) ? readFileSync(abs(rel)) : null),
    exists: async (rel) => existsSync(abs(rel)),
    isFolder: async (rel) => existsSync(abs(rel)) && statSync(abs(rel)).isDirectory(),
    write: async (rel, text) => {
      mkdirSync(dirname(abs(rel)), { recursive: true });
      writeFileSync(abs(rel), text);
    },
    remove: async (rel) => rmSync(abs(rel), { recursive: true, force: true }),
    files: async () => walk(vault, []).sort(),
  };
}

/** Both kinds start from the same settings: the vault's own trash folder, no prompts, Sync switched on so its absence on remote means something. */
function seedSettings(vault: string): void {
  const file = join(vault, '.tessera/settings.json');
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  settings.appearance = { ...settings.appearance, themeName: '' };
  settings.files = { ...settings.files, trash: 'vault', confirmDelete: false };
  settings.features = { ...settings.features, sync: true };
  writeFileSync(file, JSON.stringify(settings, null, 2));
}

async function connectRemote(page: Page, vault: string, env: Record<string, string>): Promise<void> {
  void env;
  await page.getByTestId('open-remote-vault').click();
  const dialog = page.getByRole('dialog', { name: 'Open remote vault' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: HOST })).toBeVisible();
  await dialog.getByLabel('Host', { exact: true }).fill(HOST);
  // A Node path with characters the bootstrap refuses is left to the PATH lookup.
  if (/^[A-Za-z0-9._/+-]+$/.test(process.execPath)) {
    await dialog.locator('summary', { hasText: 'Advanced' }).click();
    await dialog.getByLabel('Node path on the server').fill(process.execPath);
  }
  await dialog.getByRole('button', { name: 'Connect' }).click();
  const folder = dialog.getByLabel('Folder path');
  await expect(folder).toBeVisible({ timeout: 60_000 });
  await folder.fill(vault);
  await folder.press('Enter');
  await expect(dialog.getByRole('option', { name: 'Reference' })).toBeVisible({ timeout: 30_000 });
  await dialog.getByLabel('Vault name').fill(VAULT_NAME);
  await dialog.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
}

/** After a relaunch the app reopens the last vault; the start screen's list stands in when it does not. */
async function reopenRegistered(page: Page): Promise<void> {
  await page.waitForSelector('.ws-root, .start', { timeout: 60_000 });
  if (await page.locator('.ws-root').count()) return;
  await page.locator('.start-vault', { hasText: VAULT_NAME }).click();
}

const notFound: string[] = [];

async function afterOpen(page: Page): Promise<void> {
  // The console line for a failed load has no address, so record it here for the error report.
  page.on('response', (r) => { if (r.status() === 404) notFound.push(r.url()); });
  await waitForWorkspace(page);
  await page.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  // A restart restores the sidebar tab that was showing, which is Source Control after the Git scenario.
  await S.exec(page, 'file-explorer:open');
  // The explorer is a virtual list and earlier scenarios expand folders, so any row proves it has loaded.
  await expect(page.locator('.fx-row').first()).toBeVisible({ timeout: 60_000 });
}

async function openVault(kind: Kind): Promise<Session> {
  buildOnce();
  const root = realpathSync(tempDir(`parity-${kind}`));
  const vault = join(root, VAULT_NAME);
  execFileSync('node', [GENERATOR, vault], { stdio: 'ignore' });
  seedSettings(vault);
  mkdirSync(join(root, 'state'));
  const userData = join(root, 'userdata');
  const env: Record<string, string> = { ...GIT_ENV, XDG_STATE_HOME: join(root, 'state'), ...(kind === 'remote' ? { TESSERA_REMOTE_TEST_LOCAL: '1' } : {}) };
  const ctx = kind === 'local' ? await launch({ vault, userData, env }) : await launch({ userData, env });
  if (kind === 'remote') {
    seedVaultTheme(vault, '');
    await connectRemote(ctx.page, vault, env);
  }
  await afterOpen(ctx.page);
  return { kind, root, vault, userData, env, ctx, io: nodeIo(kind, vault), errors: [], logStart: 0 };
}

const isError = (line: string) => /^(error|pageerror):/.test(line);
function harvest(s: Session): void {
  s.errors.push(...s.ctx.logs.slice(s.logStart).filter(isError));
  s.logStart = s.ctx.logs.length;
}

/** Closes the app and opens it again on the same profile. Returns the milliseconds until the explorer shows the vault. */
async function restart(s: Session): Promise<number> {
  await s.ctx.page.evaluate(() => window.__tessera!.settings.flush());
  harvest(s);
  await s.ctx.app.close();
  const t0 = Date.now();
  s.ctx = s.kind === 'local' ? await launch({ vault: s.vault, userData: s.userData, env: s.env }) : await launch({ userData: s.userData, env: s.env });
  s.logStart = 0;
  if (s.kind === 'remote') await reopenRegistered(s.ctx.page);
  await afterOpen(s.ctx.page);
  return Date.now() - t0;
}

async function palette(page: Page, text: string): Promise<void> {
  await S.exec(page, 'command-palette:open');
  const input = page.locator('.suggest-input');
  await expect(input).toBeFocused({ timeout: 10_000 });
  await input.fill(text);
  await expect(page.locator('.suggest-item').first()).toBeVisible();
  await page.keyboard.press('Enter');
}

const setLinkDown = (l: Launched, down: boolean) =>
  l.app.evaluate((_e, d) => (globalThis as unknown as { __tesseraRemoteTestLink: { setDown(down: boolean): void } }).__tesseraRemoteTestLink.setDown(d), down);

// ---- The two describes -------------------------------------------------------------------------------------

for (const kind of ['local', 'remote'] as const) {
  test.describe(kind, () => {
    test.describe.configure({ timeout: 180_000 });
    let s: Session;
    const page = () => s.ctx.page;

    test.beforeAll(async () => {
      s = await openVault(kind);
    });
    test.afterAll(async () => {
      await s?.ctx.app.close().catch(() => {});
      if (s) rmSync(s.root, { recursive: true, force: true });
    });

    // Files and folders ----------------------------------------------------------------------------------------

    test('file explorer shows the expected folders and counts', async () => {
      record(kind, 'explorer', await S.explorerOverview(page(), s.io, facts));
    });

    test('perf: the long note opens in time (logged)', async () => {
      const t0 = Date.now();
      await page().evaluate(() => window.__tessera!.workspace.openFile('Archive/Long roast log.md'));
      await expect(S.editor(page())).toContainText('Roast log entry 0001', { timeout: 60_000 });
      const ms = Date.now() - t0;
      console.log(`PARITY ${kind}: long note first open ${ms} ms`);
      record(kind, 'perf:longNoteMs', ms);
    });

    test('quick switcher, recent files and the command palette open notes', async () => {
      await S.switcherAndPalette(page());
    });

    test('typing in a note saves to the file on disk', async () => {
      await S.openNote(page(), 'Projects/Wholesale portal.md', 'source');
      await S.typeAtEnd(page(), 'Typed in the parity spec.');
      await expect.poll(() => s.io.read('Projects/Wholesale portal.md'), { timeout: 20_000 }).toContain('Typed in the parity spec.');
      expect(await s.io.read('Projects/Wholesale portal.md')).toContain('Let cafe partners order online.');
    });

    test('live preview, source and reading view render the syntax tour', async () => {
      await S.editorModes(page());
    });

    test('attachments open in their viewers', async () => {
      await S.attachmentViewers(page());
    });

    test('a checkbox toggled in reading view is written to disk', async () => {
      await S.readingCheckbox(page(), s.io);
    });

    test('a CRLF note keeps its line ends after an edit', async () => {
      await S.crlfKeepsLineEnds(page(), s.io);
    });

    test('a note with a byte order mark keeps the mark after an edit', async () => {
      await S.bomKeepsMark(page(), s.io);
    });

    test('the long note scrolls and an edit at its end saves', async () => {
      await S.longNoteEdits(page(), s.io, facts);
    });

    test('explorer: create a note and a folder', async () => {
      await S.explorerCreate(page(), s.io);
    });

    test('explorer: rename a note and the links to it update on disk', async () => {
      await S.explorerRenameUpdatesLinks(page(), s.io);
    });

    test('explorer: move a note to another folder', async () => {
      await S.explorerMove(page(), s.io);
    });

    test('explorer: duplicate a note', async () => {
      await S.explorerDuplicate(page(), s.io);
    });

    test('explorer: delete moves the note to the vault trash folder', async () => {
      // Both kinds use the vault's own .trash here; the system trash difference is asserted separately.
      expect(await S.explorerDelete(page(), s.io)).toBe('.trash/Delete me.md');
    });

    test('explorer: sort and collapse', async () => {
      await S.explorerSortAndCollapse(page());
    });

    // Links ------------------------------------------------------------------------------------------------------

    test('links: follow a wikilink, a heading link and a block link', async () => {
      await S.followLinks(page());
    });

    test('links: following an unresolved link creates the note', async () => {
      await S.createNoteFromUnresolvedLink(page(), s.io);
    });

    test('links: backlinks, unlinked mentions and outgoing links', async () => {
      record(kind, 'links', await S.backlinksAndOutgoing(page(), facts));
    });

    test('links: hover preview shows the target note', async () => {
      await S.hoverPreview(page());
    });

    test('links: autocomplete lists notes', async () => {
      await S.linkAutocomplete(page());
    });

    // Search, tags, properties -------------------------------------------------------------------------------------

    test('search: a term, a path filter, a tag and opening a result at the match', async () => {
      record(kind, 'search', await S.searchPane(page(), facts));
    });

    test('tags pane counts nested tags', async () => {
      record(kind, 'tags', await S.tagsPane(page(), facts));
    });

    test('properties: every type is detected', async () => {
      record(kind, 'propertyTypes', await S.propertyTypes(page()));
    });

    test('properties: edit text, list and number values in the properties pane', async () => {
      await S.propertyEdits(page(), s.io);
    });

    // Graph, canvas, database ---------------------------------------------------------------------------------------

    test('graph view opens with the vault as nodes', async () => {
      record(kind, 'graph', await S.graphView(page()));
    });

    test('canvas: cards render, a card moves, a text card is added and the file is saved', async () => {
      await S.canvasEdits(page(), s.io);
    });

    test('database: table rows, board, calendar, cell edits and a new row', async () => {
      record(kind, 'database', await S.databaseViews(page(), s.io, facts));
    });

    // Workflow -----------------------------------------------------------------------------------------------------------

    test("daily notes: today's note comes from the template and the calendar shows it", async () => {
      await S.dailyNotesAndCalendar(page(), s.io);
    });

    test('templates: insert a template into a note', async () => {
      await S.templatesInsert(page(), s.io);
    });

    test('bookmarks: add one and find it in .tessera on disk', async () => {
      await S.bookmarks(page(), s.io);
    });

    test('outline lists headings and navigates; the status bar counts words', async () => {
      record(kind, 'outline', await S.outlineAndStatus(page()));
    });

    test('attachments: a pasted image lands in the vault and loads', async () => {
      await S.pasteImage(page(), s.io);
    });

    test('export: copy as HTML source reads the vault files', async () => {
      await S.exportCopiesHtml(page(), () => s.ctx.app.evaluate(({ clipboard }) => clipboard.readText()));
    });

    // Differences that are expected ---------------------------------------------------------------------------------------

    test('expected differences: Reveal in Finder, system trash, remote status item and Sync', async () => {
      const seen = await S.observeDifferences(page());
      expect(seen).toEqual(kind === 'local'
        ? { revealCommand: true, revealMenuItem: true, systemTrash: true, remoteStatusItem: 0, syncCommand: true }
        : { revealCommand: false, revealMenuItem: false, systemTrash: false, remoteStatusItem: 1, syncCommand: false });
    });

    // External changes -----------------------------------------------------------------------------------------------------

    test('external changes: an edit, a new file and a deletion on disk reach the app', async () => {
      await S.externalChanges(page(), s.io);
    });

    // Git ---------------------------------------------------------------------------------------------------------------------

    test('git: initialize, see changes, stage, commit, history and diff', async () => {
      const p = page();
      await p.waitForFunction(() => !!window.__tessera!.commands.get('git:open'), null, { timeout: 60_000 });
      await S.exec(p, 'git:open');
      await expect(p.locator('.gs')).toBeVisible();
      await p.getByRole('button', { name: 'Initialize repository' }).click();
      await expect.poll(() => existsSync(join(s.vault, '.git')), { timeout: 30_000 }).toBe(true);
      // The app's own folders are not part of the notes.
      appendFileSync(join(s.vault, '.git/info/exclude'), '.tessera/\n.trash/\n');
      // The app runs git with its own environment, so the repository needs an identity of its own to commit.
      git(s.vault, 'config', 'user.name', 'Mara Okafor');
      git(s.vault, 'config', 'user.email', 'mara@northlight.example');
      await S.exec(p, 'git:refresh');
      // The change list is virtual and sorts folders first, so Home.md is out of view; the repository holds the full list.
      await expect.poll(() => git(s.vault, 'status', '--porcelain', '-uall').split('\n').length, { timeout: 30_000 }).toBeGreaterThan(100);
      await expect(p.locator('.gs-file').first()).toBeVisible({ timeout: 30_000 });
      await palette(p, 'Git: stage all');
      await expect.poll(() => git(s.vault, 'diff', '--cached', '--name-only').split('\n').length, { timeout: 30_000 }).toBeGreaterThan(100);
      await p.locator('.gs-message').fill('Add the Northlight vault');
      await p.locator('.gs-message').press('ControlOrMeta+Enter');
      await expect.poll(() => lastSubject(s.vault), { timeout: 30_000 }).toBe('Add the Northlight vault');

      // A change made in the app shows in the Source Control pane; stage it and commit it.
      await S.openNote(p, 'Projects/Spring release.md', 'source');
      await S.typeAtEnd(p, 'Plan the label design.');
      const changed = p.locator('.gs-file', { hasText: 'Spring release' });
      await expect(changed).toBeVisible({ timeout: 30_000 });
      await changed.hover();
      await changed.getByLabel('Stage changes').click();
      await expect.poll(() => git(s.vault, 'diff', '--cached', '--name-only'), { timeout: 15_000 }).toBe('Projects/Spring release.md');
      // Commit reads the pane's own status, which is refreshed a moment after the index changes.
      await expect(p.locator('.gs-group-title', { hasText: 'Staged changes' })).toBeVisible({ timeout: 15_000 });
      await p.locator('.gs-message').fill('Plan the spring label');
      await p.locator('.gs-message').press('ControlOrMeta+Enter');
      await expect.poll(() => lastSubject(s.vault), { timeout: 30_000 }).toBe('Plan the spring label');

      await p.waitForFunction(() => window.__tessera!.commands.get('git:show-history')?.check?.(true) === true, null, { timeout: 30_000 });
      await S.exec(p, 'git:show-history');
      await expect(p.locator('.gh-root')).toBeVisible();
      await expect(p.locator('.gh-subject', { hasText: 'Plan the spring label' })).toBeVisible({ timeout: 20_000 });
      await expect(p.locator('.gh-subject', { hasText: 'Add the Northlight vault' })).toBeVisible();

      // The diff view opens from the pane.
      await S.openNote(p, 'Projects/Spring release.md', 'source');
      await S.typeAtEnd(p, ' Order the labels.');
      await S.exec(p, 'git:open');
      await p.locator('.gs-file', { hasText: 'Spring release' }).click();
      await expect(p.locator('.gd-hunk').first()).toBeVisible({ timeout: 20_000 });
      await expect(p.locator('.gd-line.gd-add').first()).toBeVisible();

      // Worktree changes pick folders on the host, so a remote vault does not offer them.
      const worktree = await p.evaluate(() => ({
        add: window.__tessera!.commands.get('git:worktree-add')?.check?.(true) === true,
        prune: window.__tessera!.commands.get('git:worktree-prune')?.check?.(true) === true,
      }));
      expect(worktree).toEqual({ add: kind === 'local', prune: kind === 'local' });
    });

    // Restart -------------------------------------------------------------------------------------------------------------------

    test('a changed setting persists in .tessera after a restart', async () => {
      const p = page();
      await p.evaluate(() => {
        const a = window.__tessera!.settings;
        a.set('editor', 'lineNumbers', true);
        a.set('appearance', 'fontSize', 18);
      });
      await p.evaluate(() => window.__tessera!.settings.flush());
      await expect.poll(() => s.io.read('.tessera/settings.json'), { timeout: 20_000 }).toContain('"fontSize": 18');
      const ms = await restart(s);
      console.log(`PARITY ${kind}: restart to explorer ready ${ms} ms`);
      record(kind, 'perf:explorerReadyMs', ms);
      expect(await page().evaluate(() => { const e = window.__tessera!.settings.store; return [e.editor.lineNumbers, e.appearance.fontSize]; })).toEqual([true, 18]);
    });

    test('three tabs and a split come back after a restart', async () => {
      const p = page();
      await S.exec(p, 'workspace:close-all');
      for (const f of ['Home.md', 'Reference/Origin guide.md', 'Link zoo.md']) await p.evaluate((x) => window.__tessera!.workspace.openFile(x, { target: 'tab' }), f);
      await S.exec(p, 'workspace:split-right');
      const layout = () => s.ctx.page.evaluate(() => ({
        tabs: document.querySelectorAll('.ws-tab').length,
        groups: document.querySelectorAll('.ws-group').length,
        files: window.__tessera!.workspace.leaves().map((l) => l.viewState().file ?? l.viewState().type).sort(),
      }));
      await expect.poll(async () => (await layout()).groups).toBe(2);
      const before = await layout();
      expect(before.tabs).toBeGreaterThanOrEqual(3);
      expect(before.files).toEqual(expect.arrayContaining(['Home.md', 'Reference/Origin guide.md', 'Link zoo.md']));
      // The layout is saved a moment after the last change; wait until the file holds every tab and the split.
      await expect.poll(async () => {
        const saved = JSON.parse((await s.io.read('.tessera/workspace.json')) || '{}');
        return [Object.keys(saved.leaves ?? {}).length, JSON.stringify(saved.main ?? {}).includes('"children"')];
      }, { timeout: 20_000 }).toEqual([before.files.length, true]);
      await restart(s);
      // Tabs restore lazily, so the comparison polls.
      await expect.poll(layout, { timeout: 30_000 }).toEqual(before);
    });

    test('the start screen offers Delete vault only for a local vault', async () => {
      const p = page();
      await S.exec(p, 'app:switch-vault');
      const entry = p.locator('.start-vault', { hasText: VAULT_NAME });
      await expect(entry).toBeVisible({ timeout: 30_000 });
      await entry.click({ button: 'right' });
      await expect(p.locator('.menu-item', { hasText: 'Remove from list' })).toBeVisible();
      await expect(p.locator('.menu-item', { hasText: 'Delete vault' })).toHaveCount(kind === 'local' ? 1 : 0);
      await p.keyboard.press('Escape');
      await entry.click();
      await afterOpen(p);
    });

    // Remote only ----------------------------------------------------------------------------------------------------------------

    if (kind === 'remote') {
      test('offline: cached notes open, search answers, edits wait and reach the server when the link returns', async () => {
        const p = page();
        const dot = p.locator('.rv-status .rv-dot');
        const board = 'Boards/Offline board.canvas';
        await S.seedNote(p, board, JSON.stringify({ nodes: [{ id: 'a', type: 'text', text: 'Offline board card', x: 0, y: 0, width: 240, height: 100 }], edges: [] }, null, '\t'));
        // Everything used offline is read once while online.
        for (const f of ['Home.md', 'Reference/Origin guide.md', 'Projects/Compostable bags.md']) {
          await S.openNote(p, f);
        }
        await p.evaluate((f) => window.__tessera!.workspace.openFile(f), board);
        await expect(p.locator('.cv-node')).toHaveCount(1, { timeout: 20_000 });
        harvest(s);

        await setLinkDown(s.ctx, true);
        try {
          await expect(dot).toHaveClass(/is-offline/, { timeout: 30_000 });
          // Notes opened earlier open from the cache.
          await S.exec(p, 'workspace:close-all');
          await S.openNote(p, 'Home.md');
          await expect(S.editor(p)).toContainText('Northlight Coffee Roasters');
          await S.openNote(p, 'Reference/Origin guide.md');
          await expect(S.editor(p)).toContainText("Where Northlight's coffees come from");
          // The search index lives in the app, so it keeps answering.
          expect(await p.evaluate(async () => (await window.__tessera!.search.search('yirgacheffe')).length)).toBeGreaterThanOrEqual(facts.yirgacheffeNotes);
          await p.evaluate(() => window.__tessera!.workspace.revealPane('search'));
          await p.locator('.sr-input-field').fill('yirgacheffe');
          await expect(p.locator('.sr-file').first()).toBeVisible({ timeout: 20_000 });
          // An edit is journaled.
          await S.openNote(p, 'Projects/Compostable bags.md', 'source');
          await S.typeAtEnd(p, 'Written while offline.');
          await expect(p.locator('.rv-status .rv-status-pending')).toHaveText(/^\d+ changes? waiting$/, { timeout: 20_000 });
          expect(await s.io.read('Projects/Compostable bags.md')).not.toContain('Written while offline.');
          // A canvas edit stays pending.
          await p.evaluate((f) => window.__tessera!.workspace.openFile(f), board);
          await expect(p.locator('.cv-node')).toHaveCount(1, { timeout: 20_000 });
          const box = (await p.locator('.cv-viewport').boundingBox())!;
          await p.mouse.dblclick(box.x + box.width - 160, box.y + box.height - 140);
          await expect(p.locator('.cv-textarea')).toBeFocused({ timeout: 10_000 });
          await p.keyboard.type('Added while offline');
          await p.keyboard.press('Escape');
          await expect(p.locator('.cv-node')).toHaveCount(2);
          await p.waitForTimeout(3_000);
          expect(await s.io.read(board)).not.toContain('Added while offline');
        } finally {
          await setLinkDown(s.ctx, false);
        }
        await expect(dot).toHaveClass(/is-connected/, { timeout: 60_000 });
        await expect.poll(() => s.io.read('Projects/Compostable bags.md'), { timeout: 60_000 }).toContain('Written while offline.');
        await expect.poll(() => s.io.read(board), { timeout: 60_000 }).toContain('Added while offline');
        expect(JSON.parse(await s.io.read(board)).nodes).toHaveLength(2);
        await expect(p.locator('.rv-status .rv-status-pending')).toHaveCount(0, { timeout: 30_000 });
        // Errors the app logged while the link was down are expected; drop them.
        s.logStart = s.ctx.logs.length;
      });
    }

    // Console -------------------------------------------------------------------------------------------------------------------------

    test('the renderer logged no errors', async () => {
      harvest(s);
      // Add an entry only with a comment that says which expected error it silences and why.
      const allowed: RegExp[] = [];
      // The fixture canvas has a link card for a page that does not exist, and the card loads it.
      const fixturePage = (u: string) => u.startsWith('https://example.org/northlight/');
      const loadFailed = /^error: Failed to load resource: the server responded with a status of 404/;
      const errors = s.errors.filter((e) => !allowed.some((a) => a.test(e)) && !(loadFailed.test(e) && notFound.every(fixturePage)));
      expect({ errors, notFound: notFound.filter((u) => !fixturePage(u)) }).toEqual({ errors: [], notFound: [] });
    });
  });
}

// ---- Comparison across kinds ---------------------------------------------------------------------------------------------------------------

test.describe('parity between local and remote', () => {
  test('values the scenarios recorded are the same for both kinds', () => {
    const local = readRecords('local');
    const remote = readRecords('remote');
    const plain = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith('perf:')));
    expect(Object.keys(plain(local)).length, 'the local describe recorded values').toBeGreaterThan(5);
    expect(plain(remote)).toEqual(plain(local));
  });

  test('remote stays within 3x of local plus 2 s', () => {
    const local = readRecords('local');
    const remote = readRecords('remote');
    for (const key of ['perf:explorerReadyMs', 'perf:longNoteMs']) {
      const l = local[key] as number | undefined;
      const r = remote[key] as number | undefined;
      console.log(`PARITY ${key}: local ${l} ms, remote ${r} ms`);
      expect(typeof l, `${key} recorded for local`).toBe('number');
      expect(typeof r, `${key} recorded for remote`).toBe('number');
      expect(r!).toBeLessThanOrEqual(l! * 3 + 2_000);
    }
  });

  test.afterAll(() => {
    for (const kind of ['local', 'remote'] as const) rmSync(recordFile(kind), { force: true });
  });
});

void basename;
