import { test, expect, _electron as electron } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, waitForWorkspace } from './electron_harness';

test('quits ten times after one completed workspace flush without leaving atomic temp files', async () => {
  test.setTimeout(240000);
  const root = mkdtempSync(join(tmpdir(), 'tessera-quit-regression-'));
  const vault = join(root, 'vault');
  mkdirSync(join(vault, '.tessera'), { recursive: true });
  writeFileSync(join(vault, 'Synthetic note.md'), '# Synthetic note\n');
  const stale = join(vault, '.tessera/.workspace.json.tessera-tmp-deadbeef');
  writeFileSync(stale, '');
  utimesSync(stale, new Date(0), new Date(0));
  try {
    for (let i = 0; i < 10; i++) {
      const app = await electron.launch({ args: [process.env.TESSERA_ELECTRON_ENTRY ?? ROOT, `--user-data-dir=${join(root, 'user-data')}`], env: { ...process.env, TESSERA_TEST_VAULT: vault }, timeout: 60000 });
      try {
        const page = await app.firstWindow();
        await page.route(/^https?:/, (route) => route.abort());
        await waitForWorkspace(page);
        expect(readdirSync(join(vault, '.tessera')).filter((n) => n.includes('.tessera-tmp-'))).toEqual([]);
        await page.evaluate(async (iteration) => {
          const app = window.__tessera!;
          await app.workspace.openFile('Synthetic note.md', { state: { mode: 'source' } });
          // A fresh vault starts on Home, so the note's editor mounts a frame after openFile resolves.
          while (!app.workspace.activeEditor()) await new Promise((done) => requestAnimationFrame(done));
          const flush = (app.workspace as unknown as { flush(): Promise<void> }).flush.bind(app.workspace);
          let count = 0;
          (app.workspace as unknown as { flush(): Promise<void> }).flush = async () => {
            count++;
            await app.fs.writeText('flush-count.txt', String(count));
            await flush();
          };
          app.workspace.activeEditor()!.setValue(`# Synthetic note\nQuit ${iteration}\n`);
        }, i);
        const closed = app.waitForEvent('close');
        await app.evaluate(({ app }) => { setTimeout(() => { app.quit(); app.quit(); }, 0); });
        await closed;
        expect(readFileSync(join(vault, 'flush-count.txt'), 'utf8')).toBe('1');
        expect(readFileSync(join(vault, 'Synthetic note.md'), 'utf8')).toContain(`Quit ${i}`);
        expect(() => JSON.parse(readFileSync(join(vault, '.tessera/workspace.json'), 'utf8'))).not.toThrow();
        expect(readdirSync(join(vault, '.tessera')).filter((n) => n.includes('.tessera-tmp-'))).toEqual([]);
      } finally { await app.close().catch(() => {}); }
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
