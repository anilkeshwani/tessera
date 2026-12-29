import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { launch, tempDir, waitForWorkspace, type Launched } from './electron_harness';
import { makeQaVault } from './visual_qa_fixtures';

// Opt-in visual tour: TESSERA_VISUAL_QA=1 npm run test:electron -- visual_qa
// Screenshots go to $TMPDIR/qa-shots/<size>-<theme>-<NN>-<state>.png and come from page.screenshot only.
test.skip(process.env.TESSERA_VISUAL_QA !== '1', 'set TESSERA_VISUAL_QA=1 to run the visual tour');
test.setTimeout(600_000);

const OUT = join(process.env.TMPDIR ?? '/tmp', 'qa-shots');
const SIZES = [
  { name: '1440', w: 1440, h: 900 },
  { name: '820', w: 820, h: 600 },
];
const THEMES = ['light', 'dark'] as const;

const NOISE = /Electron Security Warning|Autofill|DevTools|Download the React DevTools/i;

async function setSize(app: ElectronApplication, w: number, h: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setPosition(0, 25);
    win.setContentSize(cw, ch);
  }, [w, h]);
  await new Promise((r) => setTimeout(r, 500));
}

async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.evaluate(() => window.__tessera!.commands.execute('theme:use-system'));
  await page.waitForFunction((t) => document.documentElement.classList.contains(`theme-${t}`), theme);
  await page.waitForTimeout(300);
}

const state = { step: 'start' };

function watchMain(l: Launched, problems: string[]): void {
  const hook = (s: NodeJS.ReadableStream | null | undefined) => s?.on('data', (d: Buffer) => {
    const t = d.toString();
    if (!NOISE.test(t) && /error|violat|refused|uncaught/i.test(t)) problems.push(`main: ${t.trim().slice(0, 400)}`);
  });
  hook(l.app.process().stderr);
  hook(l.app.process().stdout);
  l.page.on('console', (m) => {
    // DOMPurify probes an inline handler at its first use and Chromium reports the blocked attribute; see electron_smoke.spec.ts.
    if (/inline event handler/.test(m.text())) return;
    if (m.type() === 'error' || /Content Security Policy/.test(m.text())) problems.push(`console.${m.type()} [${state.step}] ${m.location().url}:${m.location().lineNumber}: ${m.text().slice(0, 300)}`);
  });
  l.page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
}

for (const size of SIZES) {
  for (const theme of THEMES) {
    const tag = `${size.name}-${theme}`;
    test(`visual tour ${tag}`, async () => {
      mkdirSync(OUT, { recursive: true });
      const problems: string[] = [];
      const failures: string[] = [];
      let n = 0;

      // Start screen with no vault.
      const fresh = await launch({ userData: tempDir('qa-ud-fresh') });
      watchMain(fresh, problems);
      await fresh.page.waitForSelector('.start-panel', { timeout: 30_000 });
      await setSize(fresh.app, size.w, size.h);
      await fresh.page.emulateMedia({ colorScheme: theme });
      await fresh.page.waitForTimeout(500);
      await fresh.page.screenshot({ path: join(OUT, `${tag}-00-start-empty.png`) });
      await fresh.app.close();

      const vault = makeQaVault(300);
      const userData = tempDir('qa-ud');
      const l = await launch({ vault, userData });
      const { app, page } = l;
      watchMain(l, problems);
      await waitForWorkspace(page);
      await setSize(app, size.w, size.h);
      await setTheme(page, theme);
      await page.waitForTimeout(1500);
      await page.evaluate(() => {
        const w = window as unknown as { __onattr: string[] };
        w.__onattr = [];
        const scan = (e: Element) => { if ([...e.attributes].some((a) => /^on/.test(a.name))) w.__onattr.push(e.outerHTML.slice(0, 200)); };
        new MutationObserver((ms) => { for (const m of ms) { if (m.type === 'attributes') scan(m.target as Element); else m.addedNodes.forEach((n) => { if (n.nodeType === 1) { scan(n as Element); (n as Element).querySelectorAll('*').forEach(scan); } }); } }).observe(document, { subtree: true, childList: true, attributes: true });
      });

      const shot = async (name: string) => {
        n++;
        await page.waitForTimeout(350);
        await page.screenshot({ path: join(OUT, `${tag}-${String(n).padStart(2, '0')}-${name}.png`) });
      };
      const run = (cmd: string) => page.evaluate((c) => window.__tessera!.commands.execute(c), cmd);
      const open = (p: string, mode?: string, target?: 'current' | 'tab' | 'split-right' | 'split-down') =>
        page.evaluate(([path, m, t]) => window.__tessera!.workspace.openFile(path!, { target: (t as 'tab') || undefined, state: m ? { mode: m } : undefined }), [p, mode ?? '', target ?? ''] as const);
      const clean = async () => {
        for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
      };
      const step = async (name: string, fn: () => Promise<void>) => {
        state.step = `${tag}/${name}`;
        try {
          await fn();
          await shot(name);
        } catch (e) {
          failures.push(`${name}: ${(e as Error).message.split('\n')[0]}`);
          try {
            await shot(`${name}-FAILED`);
          } catch {
            /* window gone */
          }
        }
        await clean();
      };
      const ws = () => page.evaluate(() => window.__tessera!.workspace);

      await step('workspace-initial', async () => {});

      await step('explorer-nested', async () => {
        await page.evaluate(() => window.__tessera!.workspace.revealPane('file-explorer'));
        for (const p of ['Projects', 'Projects/Alpha', 'Projects/Alpha/Design', 'Projects/Alpha/Design/Specs', 'Projects/Alpha/Design/Specs/Deep', 'Long names', 'Many files']) {
          const row = page.locator(`.fx-row[data-path="${p}"]`);
          if (await row.count()) {
            const open = await row.locator('.fx-chevron svg.is-open').count();
            if (!open) await row.click();
          }
        }
        await page.waitForTimeout(300);
      });

      await step('note-live-preview', async () => {
        await open('Long note.md', 'live');
        await page.waitForSelector('.cm-content');
        await page.waitForTimeout(1800);
      });
      await step('note-live-preview-scrolled-math-mermaid', async () => {
        await page.evaluate(() => {
          const s = document.querySelector('.cm-scroller') as HTMLElement;
          s.scrollTop = s.scrollHeight * 0.38;
        });
        await page.waitForTimeout(1500);
      });
      await step('note-live-preview-scrolled-embeds', async () => {
        await page.evaluate(() => {
          const s = document.querySelector('.cm-scroller') as HTMLElement;
          s.scrollTop = s.scrollHeight * 0.62;
        });
        await page.waitForTimeout(1200);
      });
      await step('note-source-mode', async () => {
        await open('Long note.md', 'source');
        await page.evaluate(() => ((document.querySelector('.cm-scroller') as HTMLElement).scrollTop = 0));
      });
      await step('note-reading-view', async () => {
        await open('Long note.md', 'reading');
        await page.waitForSelector('.katex', { state: 'attached', timeout: 15_000 });
        await page.waitForTimeout(2500);
      });
      await step('note-reading-view-lower', async () => {
        await page.evaluate(() => {
          const s = Array.from(document.querySelectorAll('.md-reading, .markdown-reading-view, .ws-leaf-content *')).find((e) => (e as HTMLElement).scrollHeight > (e as HTMLElement).clientHeight + 50 && getComputedStyle(e).overflowY !== 'visible') as HTMLElement | undefined;
          if (s) s.scrollTop = s.scrollHeight * 0.55;
        });
        await page.waitForTimeout(1000);
      });
      await step('hover-preview', async () => {
        await open('Long note.md', 'reading');
        await page.waitForTimeout(800);
        const link = page.locator('a.internal-link, .md-internal-link, a[data-href]').first();
        await link.scrollIntoViewIfNeeded();
        await link.hover();
        await page.waitForSelector('.md-hover-card', { timeout: 4000 });
        await page.waitForTimeout(600);
      });
      await page.mouse.move(5, 5);

      await step('split-two-panes', async () => {
        await open('Long note.md', 'live');
        await open('Alpha.md', 'live', 'split-right');
        await page.waitForTimeout(600);
      });
      await step('split-three-panes', async () => {
        await open('Beta.md', 'reading', 'split-down');
        await page.waitForTimeout(600);
      });
      // Collapse the splits again for the next states.
      await page.evaluate(() => {
        const w = window.__tessera!.workspace;
        for (const leaf of w.leaves().slice(1)) w.closeLeaf(leaf);
      });

      await step('tabs-overflow-25', async () => {
        const names = await page.evaluate(() => window.__tessera!.vault.markdownFiles().slice(0, 40).map((f) => f.path));
        for (const p of ['Long note.md', 'Alpha.md', 'Beta.md', 'Gamma.md', ...names].slice(0, 25)) await open(p, 'live', 'tab');
        await page.waitForTimeout(500);
      });

      await step('quick-switcher', async () => {
        await run('switcher:open');
        await page.keyboard.type('alp');
        await page.waitForSelector('.suggest');
      });
      await step('command-palette', async () => {
        await run('command-palette:open');
        await page.keyboard.type('toggle');
        await page.waitForSelector('.suggest');
      });
      await step('search-pane-results', async () => {
        await run('global-search:open');
        await page.keyboard.type('Alpha');
        await page.waitForTimeout(1500);
      });
      await step('search-pane-no-results', async () => {
        await page.keyboard.press('ControlOrMeta+a');
        await page.keyboard.type('zzzzqqqq-nothing');
        await page.waitForTimeout(1000);
      });

      await open('Long note.md', 'live');
      await step('backlinks-pane', async () => {
        await open('Alpha.md', 'live');
        await page.evaluate(() => window.__tessera!.workspace.revealPane('backlinks'));
      });
      await step('outline-pane', async () => {
        await open('Long note.md', 'live');
        await page.evaluate(() => window.__tessera!.workspace.revealPane('outline'));
      });
      await step('tags-pane', async () => {
        await page.evaluate(() => window.__tessera!.workspace.revealPane('tags'));
      });
      await step('file-properties-pane', async () => {
        await page.evaluate(() => window.__tessera!.workspace.revealPane('file-properties'));
      });
      await step('all-properties-pane', async () => {
        await page.evaluate(() => window.__tessera!.workspace.revealPane('all-properties'));
      });
      await step('outgoing-and-footnotes-pane', async () => {
        await page.evaluate(() => window.__tessera!.workspace.revealPane('outgoing-links'));
      });
      await step('footnotes-pane', async () => {
        await page.evaluate(() => window.__tessera!.workspace.revealPane('footnotes'));
      });

      await step('graph-view', async () => {
        await run('graph:open');
        await page.waitForTimeout(3500);
      });
      await step('canvas-view', async () => {
        await open('Board.canvas');
        await page.waitForTimeout(2000);
      });
      await step('base-table-view', async () => {
        await open('Library.base');
        await page.waitForTimeout(1500);
      });
      await step('base-card-view', async () => {
        const tab = page.getByRole('tab', { name: /Card view/ }).or(page.getByText('Card view', { exact: true })).first();
        await tab.click({ timeout: 4000 });
        await page.waitForTimeout(800);
      });

      const tabIds = await page.evaluate(() => (window.__tessera!.workspace as any).settingsTabList().map((t: { id: string }) => t.id));
      for (const id of tabIds) {
        await step(`settings-${id}`, async () => {
          await page.evaluate((i) => window.__tessera!.ui.openSettings(i), id);
          await page.waitForSelector('.modal-settings', { timeout: 5000 });
          await page.waitForTimeout(700);
        });
      }

      await open('Long note.md', 'live');
      await step('context-menu-explorer-file', async () => {
        await page.evaluate(() => window.__tessera!.workspace.revealPane('file-explorer'));
        await page.locator('.fx-row[data-path="Alpha.md"]').click({ button: 'right' });
        await page.waitForSelector('.menu, [role=menu]');
      });
      await step('context-menu-explorer-folder', async () => {
        await page.locator('.fx-row[data-path="Projects"]').click({ button: 'right' });
        await page.waitForSelector('.menu, [role=menu]');
      });
      await step('context-menu-tab', async () => {
        await page.locator('.ws-tab').first().click({ button: 'right' });
        await page.waitForSelector('.menu, [role=menu]');
      });
      await step('context-menu-editor', async () => {
        await page.locator('.cm-content').first().click({ button: 'right', position: { x: 60, y: 30 } });
        await page.waitForTimeout(500);
      });
      await step('modal-dialog', async () => {
        await page.evaluate(() =>
          window.__tessera!.ui.modal({ title: 'Example modal', content: (close: () => void) => {
            const d = document.createElement('div');
            d.className = 'dialog-body';
            d.innerHTML = '<p>A modal with body text that should wrap cleanly and keep readable padding.</p><input class="text-input" placeholder="Input" /><div class="dialog-actions"><button class="btn">Cancel</button><button class="btn btn-primary">Confirm</button></div>';
            d.querySelector('button')!.addEventListener('click', close);
            return d as unknown as never;
          } }),
        );
        await page.waitForTimeout(300);
      });
      await step('notice-toast', async () => {
        await page.evaluate(() => window.__tessera!.ui.notice('A notice toast with a message', { timeout: 20000 }));
        await page.evaluate(() => window.__tessera!.ui.notice('An error notice', { kind: 'error', timeout: 20000 }));
      });

      await step('status-bar-focus', async () => {
        await open('Long note.md', 'live');
        await page.locator('.cm-content').first().click();
      });

      await step('sidebars-collapsed', async () => {
        await page.evaluate(() => {
          window.__tessera!.workspace.toggleSidebar('left', false);
          window.__tessera!.workspace.toggleSidebar('right', false);
        });
        await page.waitForTimeout(500);
      });
      await step('sidebars-open-again', async () => {
        await page.evaluate(() => {
          window.__tessera!.workspace.toggleSidebar('left', true);
          window.__tessera!.workspace.toggleSidebar('right', true);
        });
      });

      await step('vault-picker', async () => {
        await run('app:switch-vault');
        await page.waitForSelector('.start-panel', { timeout: 10_000 });
      });

      problems.push(...(await page.evaluate(() => (window as unknown as { __onattr: string[] }).__onattr)).map((h) => `inline handler attribute: ${h}`));
      await app.close();
      rmSync(vault, { recursive: true, force: true });
      expect(failures, `failed states in ${tag}`).toEqual([]);
      expect(problems, `console and CSP problems in ${tag}`).toEqual([]);
    });
  }
}
