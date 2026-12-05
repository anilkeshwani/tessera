import { test, expect } from './harness';
import { boot } from './skin_acceptance_support';
import { writeFileSync } from 'node:fs';

test('prose and fenced code typing, including large paragraphs @perf', async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop');
  test.setTimeout(600_000);
  await boot(page, 'light');
  const cases = (process.env.PERF_CASES ?? 'prose,beside-code,inside-code,6mb,16mb,6mb-line,16mb-line').split(',');
  for (const name of cases) {
    await page.evaluate(async name => {
      const app = window.__tessera!;
      const prose = '# Invented survey\n\nThe tide pool holds clear water near the ledge.\n';
      const code = '\n```\ndef survey():\n' + Array.from({ length: 299 }, (_, i) => `    sample_${i} = ${i}\n`).join('') + '```\n';
      const size = name.startsWith('6mb') ? 6_000_000 : name.startsWith('16mb') ? 16_000_000 : 0;
      const line = 'The tide pool holds clear water near the ledge.\n';
      const text = size ? prose + (name.endsWith('-line') ? 'a'.repeat(size) : line.repeat(Math.ceil(size / line.length)).slice(0, size)) : prose + (name.includes('code') ? code : '');
      const path = `Timing ${name}.md`;
      await app.vault.create(path, text);
      await app.workspace.openFile(path, { state: { mode: 'live' } });
      await app.metadata.ready;
      await (app.metadata as unknown as { idle(): Promise<void> }).idle();
    }, name);
    await expect(page.locator('.cm-content')).toBeVisible();
    await page.evaluate(name => {
      const view = window.__tessera!.workspace.activeEditor()!.cm;
      const line = name === 'inside-code' ? 10 : name.endsWith('mb') ? Math.floor(view.state.doc.lines / 2) : 3;
      const anchor = name.endsWith('-line') ? Math.floor(view.state.doc.length / 2) : view.state.doc.line(line).to;
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
      view.focus();
    }, name);
    await page.waitForTimeout(1500);
    const cdp = process.env.PERF_PROFILE ? await page.context().newCDPSession(page) : null;
    if (cdp) {
      await cdp.send('Profiler.enable');
      await cdp.send('Profiler.setSamplingInterval', { interval: 100 });
      await cdp.send('Profiler.start');
    }
    const timing = await page.evaluate(async () => {
      const view = window.__tessera!.workspace.activeEditor()!.cm;
      const dispatch: number[] = [], total: number[] = [];
      for (let i = 0; i < 40; i++) {
        const start = performance.now();
        view.dispatch(view.state.replaceSelection('x'), { userEvent: 'input.type' });
        dispatch.push(performance.now() - start);
        (view as unknown as { measure(): void }).measure();
        void view.dom.offsetHeight;
        total.push(performance.now() - start);
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const stats = (values: number[]) => {
        const sorted = [...values].sort((a, b) => a - b);
        return { median: sorted[20], p95: sorted[38], samples: values };
      };
      return { chars: view.state.doc.length, dispatch: stats(dispatch), total: stats(total) };
    });
    console.log('LARGE_NOTE_TYPING ' + JSON.stringify({ label: process.env.PERF_LABEL, name, ...timing }));
    if (cdp) {
      const { profile } = await cdp.send('Profiler.stop');
      writeFileSync(info.outputPath(`typing-${name}.cpuprofile`), JSON.stringify(profile));
      await info.attach(`typing-${name}`, { body: JSON.stringify(profile), contentType: 'application/json' });
      await cdp.detach();
    }
    expect(timing.total.samples).toHaveLength(40);
  }
});
