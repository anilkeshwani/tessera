import { test, expect, ORIGIN } from './harness';

test('display title hot paths on 10,000 notes @perf', async ({ app: page }) => {
  test.setTimeout(300_000);
  await page.route(`${ORIGIN}/__seed`, (r) => r.fulfill({ body: '<!doctype html><title>seed</title>', contentType: 'text/html' }));
  await page.goto(`${ORIGIN}/__seed`);
  await page.evaluate(async () => {
    const code = `onmessage = async () => {
      const root = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('vaults', {create:true})).getDirectoryHandle('display-title-perf', {create:true});
      const encoder = new TextEncoder();
      for (let i = 0; i < 10000; i++) {
        const name = 'Note ' + String(i).padStart(5, '0');
        const h = await (await root.getFileHandle(name + '.md', {create:true})).createSyncAccessHandle();
        h.write(encoder.encode('---\\ntitle: Research ' + String(i).padStart(5, '0') + '\\n---\\n# Research ' + i + '\\n\\nSynthetic tide observations.\\n'), {at:0}); h.close();
      }
      postMessage('done');
    };`;
    await new Promise<void>((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const worker = new Worker(url);
      worker.onmessage = () => { worker.terminate(); URL.revokeObjectURL(url); resolve(); };
      worker.onerror = (e) => { worker.terminate(); URL.revokeObjectURL(url); reject(new Error(e.message)); };
      worker.postMessage(null);
    });
    localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id: 'display-title-perf', name: 'Display title performance', lastOpened: 0 }], lastOpenedId: 'display-title-perf' }));
  });
  await page.goto(ORIGIN);
  await page.waitForFunction(() => performance.getEntriesByName('tessera:index-ready').length > 0, null, { timeout: 120_000 });
  await page.waitForTimeout(2000);
  for (const source of ['filename', 'property']) {
    await page.evaluate(async (source) => {
      const app = window.__tessera!;
      app.settings.set('files', 'displayTitleSource' as never, source as never);
      await app.settings.flush();
    }, source);
    await page.reload();
    await page.waitForFunction(() => performance.getEntriesByName('tessera:index-ready').length > 0, null, { timeout: 120_000 });
    await page.waitForTimeout(2000);
    await page.reload();
    await page.waitForFunction(() => performance.getEntriesByName('tessera:index-ready').length > 0, null, { timeout: 120_000 });
    const titlesReady = source === 'property' && !process.env.TITLE_PERF_BASELINE ? await page.evaluate(async () => {
      while (!window.__tessera!.titles?.get()?.peek('Note 09999.md')) await new Promise((r) => requestAnimationFrame(r));
      return performance.now();
    }) : undefined;
    await page.waitForTimeout(1000);
    if (source === 'property' && !process.env.TITLE_PERF_BASELINE) {
      await expect(page.locator('.fx-row[data-path="Note 00001.md"] .fx-name')).toHaveText('Research 00001');
    }
    const startup = await page.evaluate(() => ({ ...Object.fromEntries(performance.getEntriesByType('mark').filter((m) => m.name.startsWith('tessera:')).map((m) => [m.name, m.startTime])), restored: (window.__tessera!.metadata as unknown as { stats: { restored: number } }).stats.restored }));
    expect(startup.restored).toBe(10_000);
    const result = await page.evaluate(async () => {
      const app = window.__tessera!;
      const frame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      const percentile = (values: number[], p: number) => values.sort((a, b) => a - b)[Math.floor((values.length - 1) * p)];
      app.workspace.revealPane('file-explorer');
      await frame();
      const list = document.querySelector<HTMLElement>('.fx-list')!;
      const gaps: number[] = [];
      let last = performance.now();
      for (let i = 0; i < 120; i++) {
        list.scrollTop = i * 500;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now(); gaps.push(now - last); last = now;
      }
      const keys: number[] = [];
      for (let pass = 0; pass < 7; pass++) {
        app.commands.execute('switcher:open');
        while (!document.querySelector('.suggest-item')) await frame();
        await new Promise((r) => setTimeout(r, 300));
        const input = document.querySelector<HTMLInputElement>('.suggest-input')!;
        for (const c of 'Note 042') {
          const t = performance.now(); input.value += c; input.dispatchEvent(new Event('input', { bubbles: true }));
          document.body.getBoundingClientRect(); keys.push(performance.now() - t); await frame();
        }
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await frame();
      }
      await app.workspace.openFile('Note 00000.md');
      while (!app.workspace.activeEditor()) await frame();
      const editor = app.workspace.activeEditor()!;
      const completion: number[] = [];
      const suggestions: number[] = [];
      for (let pass = 0; pass < 7; pass++) {
        editor.setValue('\n\n[['); editor.setCursor({ line: 2, ch: 2 }); editor.focus();
        for (const c of 'Note 042') {
          let ready = 0;
          const observer = new MutationObserver((records) => {
            if (!ready && records.some((r) => (r.target instanceof Element && r.target.closest('.cm-tooltip-autocomplete')) || [...r.addedNodes].some((n) => n instanceof Element && (n.matches('.cm-tooltip-autocomplete') || n.querySelector('.cm-tooltip-autocomplete'))))) ready = performance.now();
          });
          observer.observe(document.body, { childList: true, subtree: true });
          const t = performance.now();
          editor.cm.dispatch(editor.cm.state.replaceSelection(c), { userEvent: 'input.type' });
          document.body.getBoundingClientRect(); completion.push(performance.now() - t);
          await new Promise((r) => setTimeout(r, 150));
          observer.disconnect();
          if (ready) suggestions.push(ready - t);
        }
      }
      return { scrollP95: percentile(gaps, .95), switcherMedian: percentile(keys, .5), switcherP95: percentile(keys, .95), switcherMax: Math.max(...keys), autocompleteKeyP95: percentile(completion, .95), autocompleteSuggestionsP95: suggestions.length ? percentile(suggestions, .95) : null, autocompleteSamples: suggestions.length, notes: app.vault.markdownFiles().length };
    });
    console.log(JSON.stringify({ source, startup, titlesReady, ...result }));
    expect(result.notes).toBe(10000);
    expect(result.autocompleteSamples).toBeGreaterThanOrEqual(42);
  }
});
