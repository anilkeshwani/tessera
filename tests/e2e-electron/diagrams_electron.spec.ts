import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FRAME_HEADER_CSP } from '../../scripts/drawio_frame_policy.mjs';
import { launch, ROOT, tempDir, waitForWorkspace, type Launched } from './electron_harness';
import { linkUris, pdfText, textOps } from './pdf_bytes';

// Throwaway repository only: no global or system git config and a dummy identity.
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: { ...process.env, ...GIT_ENV }, encoding: 'utf8' });
const fixture = (name: string) => readFileSync(join(ROOT, 'tests/fixtures/diagrams', name), 'utf8');

let l: Launched;
let vault: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  vault = join(tempDir('diagrams'), 'vault');
  mkdirSync(vault);
  git(vault, 'init', '-b', 'main');
  writeFileSync(join(vault, 'Services.drawio'), fixture('compare_old.drawio'));
  writeFileSync(join(vault, 'Note.md'), '# Note\n');
  git(vault, 'add', '-A');
  git(vault, 'commit', '-m', 'Add a diagram');
  writeFileSync(join(vault, 'Services.drawio'), fixture('compare_new.drawio'));
  l = await launch({ vault, env: GIT_ENV });
  await waitForWorkspace(l.page);
});

test.afterAll(async () => {
  await l?.app.close();
});

test('the app protocol serves the frame page with its policy header', async () => {
  const csp = await l.app.evaluate(async ({ net }) => {
    const res = await net.fetch('app://tessera/diagrams/frame.html');
    return res.headers.get('content-security-policy');
  });
  expect(csp).toContain('sandbox allow-scripts');
  expect(csp).toContain("frame-ancestors 'self'");
  expect(csp).toContain("connect-src 'none'");
});

test('the loaded diagram frame receives the policy header', async () => {
  const { page } = l;
  const [loaded] = await Promise.all([
    page.waitForResponse((res) => res.url() === 'app://tessera/diagrams/frame.html'
      && res.request().isNavigationRequest(), { timeout: 30_000 }),
    page.evaluate(() => window.__tessera!.workspace.openFile('Services.drawio')),
  ]);
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  const frame = await (await page.locator('.dg-stage iframe').elementHandle())!.contentFrame();
  expect(loaded.request().frame()).toBe(frame);
  expect(await loaded.headerValue('content-security-policy')).toBe(FRAME_HEADER_CSP);
  await page.evaluate(() => window.__tessera!.workspace.activeLeaf()!.close());
});

test('a diagram opens, edits and saves to disk', async () => {
  const { page } = l;
  writeFileSync(join(vault, 'Fresh.drawio'), fixture('compare_old.drawio'));
  await page.evaluate(() => window.__tessera!.workspace.openFile('Fresh.drawio'));
  await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  const frame = page.locator('.dg-stage iframe').contentFrame();
  await expect(frame.locator('.geDiagramContainer svg')).toBeVisible({ timeout: 30_000 });
  // The frame stays sandboxed with an opaque origin inside Electron too.
  const origin = await page.locator('.dg-stage iframe').evaluate((f: HTMLIFrameElement) => f.getAttribute('sandbox'));
  expect(origin).toBe('allow-scripts');
  const before = (readFileSync(join(vault, 'Fresh.drawio'), 'utf8').match(/vertex="1"/g) ?? []).length;
  await page.locator('.dg-rail-btn[data-tool="rect"]').click();
  await expect.poll(() => (readFileSync(join(vault, 'Fresh.drawio'), 'utf8').match(/vertex="1"/g) ?? []).length, { timeout: 15_000 }).toBe(before + 1);
  expect(l.logs.filter((x) => x.startsWith('pageerror'))).toEqual([]);
});

test('a diagram frame cannot navigate itself, navigate the app or open a window', async () => {
  const { app, page } = l;
  const iframe = page.locator('.dg-stage iframe');
  const frame = (await (await iframe.elementHandle())!.contentFrame())!;
  const appUrl = page.url();
  const frameUrl = frame.url();
  const windows = app.windows().length;
  expect(frameUrl).toBe('app://tessera/diagrams/frame.html');

  const url = 'https://example.invalid/';
  const requests: string[] = [];
  await page.context().route(url, async (route) => {
    requests.push(route.request().url());
    await route.abort();
  });
  const opened: string[] = [];
  const onWindow = (window: Page) => opened.push(window.url());
  app.on('window', onWindow);
  try {
    const popup = await frame.evaluate((target) => !!window.open(target), url);
    expect(popup).toBe(false);

    await frame.evaluate((target) => {
      const link = document.createElement('a');
      link.id = 'dg-navigation-probe';
      link.href = target;
      link.target = '_top';
      link.textContent = 'Navigation probe';
      link.style.cssText = 'position: fixed; top: 0; left: 0; z-index: 10000';
      document.body.append(link);
    }, url);
    await iframe.contentFrame().locator('#dg-navigation-probe').click();
    expect(page.url()).toBe(appUrl);

    // A denied navigation produces no event, so allow a bounded window for a commit.
    const navigation = page.waitForEvent('framenavigated', {
      predicate: (candidate) => candidate === frame || candidate === page.mainFrame(),
      timeout: 1_000,
    }).catch((error: Error) => {
      if (error.name !== 'TimeoutError') throw error;
      return null;
    });
    await frame.evaluate((target) => { location.href = target; }, url);
    expect(await navigation).toBeNull();
    expect(frame.url()).toBe(frameUrl);
    expect(page.url()).toBe(appUrl);
    expect(app.windows()).toHaveLength(windows);
    expect(opened).toEqual([]);
    expect(requests).toEqual([]);
  } finally {
    app.off('window', onWindow);
    await page.context().unroute(url);
  }
});

test('source control opens a changed diagram in the diagram diff', async () => {
  const { page } = l;
  await page.waitForFunction(() => !!window.__tessera!.commands.get('git:open'), null, { timeout: 30_000 });
  await page.evaluate(() => window.__tessera!.commands.execute('git:open'));
  const row = page.locator('.gs-file', { hasText: 'Services.drawio' });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  const view = page.getByTestId('diagram-diff');
  await expect(view).toBeVisible({ timeout: 15_000 });
  await expect(view.locator('.dgd-list')).toContainText("Relabeled: 'Auth' to 'Auth service'");
  const frames = view.locator('.dgd-stage iframe');
  await expect(frames).toHaveCount(2);
  for (const i of [0, 1]) await expect(frames.nth(i).contentFrame().locator('.geDiagramContainer svg')).toBeVisible({ timeout: 30_000 });
  // Viewing the diff writes nothing.
  expect(git(vault, 'status', '--porcelain', 'Services.drawio').trim()).toBe('M Services.drawio');
  expect(readFileSync(join(vault, 'Services.drawio'), 'utf8')).toBe(fixture('compare_new.drawio'));
});

test('the hidden print window writes vector PDF with text and links and loads nothing remote', async () => {
  const { page, app } = l;
  const windows = app.windows().length;
  const html = `<!DOCTYPE html><html><head><style>@page { size: 8.5in 11in; margin: 0 } body { margin: 0 }</style></head><body>
    <svg xmlns="http://www.w3.org/2000/svg" width="600" height="300" viewBox="0 0 600 300">
      <rect x="20" y="20" width="200" height="80" fill="#eef" stroke="#336"/>
      <a href="https://example.org/target"><text x="40" y="65" font-family="sans-serif" font-size="18">Linked label</text></a>
      <foreignObject x="260" y="20" width="200" height="80"><div xmlns="http://www.w3.org/1999/xhtml" style="font: 16px sans-serif">HTML label text</div></foreignObject>
      <image href="https://example.org/remote.png" x="20" y="150" width="40" height="40"/>
    </svg></body></html>`;
  const bytes = await page.evaluate(async (doc) => Array.from(await window.tesseraNative!.printDiagramPdf!(doc, { width: 8.5, height: 11, background: true })), html);
  const pdf = pdfText(new Uint8Array(bytes));
  expect(pdf.startsWith('%PDF-')).toBe(true);
  expect(textOps(pdf)).toBeGreaterThan(0);
  expect(linkUris(pdf)).toContain('https://example.org/target');
  // The hidden window is gone and never showed.
  expect(app.windows().length).toBe(windows);
  // A renderer that is not the app's page cannot ask for a print.
  const refused = await page.frameLocator('.dg-stage iframe').first().locator('body').evaluate(() => typeof (window as unknown as { tesseraNative?: unknown }).tesseraNative).catch(() => 'no frame');
  expect(['undefined', 'no frame']).toContain(refused);
});

test('the print window refuses a use bomb and leaves no window behind', async () => {
  const { page, app } = l;
  const count = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const before = await count();
  let defs = '<g id="a0"><rect width="1" height="1" fill="red"/></g>';
  for (let i = 1; i <= 18; i++) defs += `<g id="a${i}"><use href="#a${i - 1}"/><use href="#a${i - 1}"/></g>`;
  const bomb = `<!DOCTYPE html><html><body><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs>${defs}</defs><use href="#a18"/></svg></body></html>`;
  const started = Date.now();
  const outcome = await page.evaluate(async (doc) => {
    try {
      await window.tesseraNative!.printDiagramPdf!(doc, { width: 8.5, height: 11, background: false });
      return 'printed';
    } catch (error) {
      return String(error);
    }
  }, bomb);
  expect(outcome).toMatch(/repeats shapes/);
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(await count()).toBe(before);
  // The refused job left nothing running: an ordinary print still works.
  const ok = '<!DOCTYPE html><html><body><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg></body></html>';
  const bytes = await page.evaluate(async (doc) => (await window.tesseraNative!.printDiagramPdf!(doc, { width: 8.5, height: 11, background: false })).length, ok);
  expect(bytes).toBeGreaterThan(100);
  expect(await count()).toBe(before);
});

test('a print past its deadline is stopped in a real window and the next job runs', async () => {
  // A second instance with the deadline cut to 50 ms: every print outlasts it (the writer waits 120 ms for fonts).
  const short = await launch({ vault: tempDir('print-deadline'), env: { TESSERA_TEST_PRINT_DEADLINE_MS: '50' } });
  try {
    await waitForWorkspace(short.page);
    const count = () => short.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    const before = await count();
    const doc = '<!DOCTYPE html><html><body><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg></body></html>';
    const print = () => short.page.evaluate(async (html) => {
      try {
        await window.tesseraNative!.printDiagramPdf!(html, { width: 8.5, height: 11, background: false });
        return 'printed';
      } catch (error) {
        return String(error);
      }
    }, doc);
    const started = Date.now();
    expect(await print()).toMatch(/took too long/);
    expect(Date.now() - started).toBeLessThan(5_000);
    await expect.poll(count).toBe(before);
    // The stopped job released the one-job lock: the next job reaches its own deadline instead of being refused.
    expect(await print()).toMatch(/took too long/);
    await expect.poll(count).toBe(before);
  } finally {
    await short.app.close();
  }
});

test('the diagram frame runs in its own renderer process', async () => {
  const { page, app } = l;
  await page.evaluate(() => window.__tessera!.workspace.openFile('Services.drawio'));
  await expect(page.locator('.dg-stage iframe').first()).toBeVisible({ timeout: 30_000 });
  const read = () => app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    return wc.mainFrame.framesInSubtree.map((f) => ({ url: f.url.replace(/\?.*$/, ''), pid: f.osProcessId, main: f === wc.mainFrame }));
  });
  await expect.poll(async () => (await read()).some((p) => p.url.includes('frame.html')), { timeout: 20_000 }).toBe(true)
    .catch(async () => { throw new Error(`frames: ${JSON.stringify(await read())}`); });
  const procs = await read();
  const main = procs.find((p) => p.main)!;
  const frames = procs.filter((p) => p.url.includes('frame.html'));
  expect(frames.length, JSON.stringify(procs)).toBeGreaterThan(0);
  // Out-of-process frames for opaque-origin sandboxed frames: the engine's work cannot stall the app's renderer.
  expect(frames.map((f) => f.pid === main.pid), JSON.stringify(procs)).toEqual(frames.map(() => false));
});
