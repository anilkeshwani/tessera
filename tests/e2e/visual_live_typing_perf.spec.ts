import { readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { expect, ORIGIN, test } from './harness';

const BIG = 'Typing survey.md';
const VAULT_ID = 'visual-live-typing';
const MODE = process.env.PERF_MODE ?? 'live';
const LIB = readFileSync(join(process.cwd(), 'scripts/synthetic_vault_lib.mjs'), 'utf8').replace(/^export /gm, '');

function bigNote(): string {
  const lines = ['---', 'tags: [tide-pool]', 'site: Lantern Shoal', '---'];
  for (let i = 0; i < 10_000; i++) {
    if (i % 40 === 0) lines.push(`## Section ${i / 40}`);
    else if (i % 4 === 0) lines.push('');
    else if (i % 7 === 0) lines.push(`- item ${i} with **bold** and [[Glass basin field journal]] and #tag${i % 5}`);
    else lines.push(`Line ${i} has some *emphasis*, \`code\` and a [link](https://example.com/${i}) to read.${i === 9_990 ? '[^end]' : ''}`);
  }
  lines.push('', '[^end]: The last survey line carries a footnote so the margin column has work to do.', '');
  return lines.join('\n');
}

const SEED = `${LIB}
onmessage = async ({ data: { id, path, text } }) => {
  try {
    const top = await navigator.storage.getDirectory();
    const vaults = await top.getDirectoryHandle('vaults', { create: true });
    const root = await vaults.getDirectoryHandle(id, { create: true });
    const dirs = new Map([['', root]]);
    const dirOf = async (path) => {
      if (dirs.has(path)) return dirs.get(path);
      const split = path.lastIndexOf('/');
      const parent = await dirOf(split < 0 ? '' : path.slice(0, split));
      const dir = await parent.getDirectoryHandle(path.slice(split + 1), { create: true });
      dirs.set(path, dir);
      return dir;
    };
    const enc = new TextEncoder();
    for (const note of [...generateVault(9999, 7), { path, text }]) {
      const split = note.path.lastIndexOf('/');
      const dir = await dirOf(split < 0 ? '' : note.path.slice(0, split));
      const file = await dir.getFileHandle(note.path.slice(split + 1), { create: true });
      const handle = await file.createSyncAccessHandle();
      handle.truncate(0);
      handle.write(enc.encode(note.text));
      handle.close();
    }
    postMessage({ done: true });
  } catch (error) { postMessage({ error: String(error) }); }
};`;

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

test(`@perf ${MODE} typing with 10,000 synthetic notes`, async ({ app: page }, info) => {
  test.skip(info.project.name !== 'desktop' || process.env.TESSERA_SANDBOX === '1', 'Requires desktop Chromium with worker processes');
  test.setTimeout(300_000);
  const baseline = process.env.TESSERA_BASELINE_DIST;
  const changed = process.env.TESSERA_DIST ?? join(process.cwd(), 'dist');
  const builds = baseline ? [{ label: 'parent', dist: baseline }, { label: 'changed', dist: changed }] : [{ label: process.env.PERF_LABEL ?? 'changed', dist: changed }];
  let distribution = changed;
  let parentShape: unknown;
  if (baseline) await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = extname(path) ? decodeURIComponent(path) : '/index.html';
    const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.json': 'application/json' };
    try {
      await route.fulfill({ body: readFileSync(join(distribution, file)), contentType: types[extname(file)] ?? 'application/octet-stream' });
    } catch {
      await route.fulfill({ status: 404, body: 'not found' });
    }
  });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.route(`${ORIGIN}/__typing_seed`, (route) => route.fulfill({ body: '<!doctype html><title>Typing seed</title>', contentType: 'text/html' }));
  await page.goto(`${ORIGIN}/__typing_seed`);
  await page.evaluate(async ({ source, id, path, text }) => {
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    const worker = new Worker(url);
    try {
      await new Promise<void>((resolve, reject) => {
        worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve();
        worker.onerror = reject;
        worker.postMessage({ id, path, text });
      });
    } finally {
      worker.terminate();
      URL.revokeObjectURL(url);
    }
    localStorage.setItem('tessera:vaults', JSON.stringify({ vaults: [{ id, name: 'Synthetic typing vault', lastOpened: 0 }], lastOpenedId: id }));
  }, { source: SEED, id: VAULT_ID, path: BIG, text: bigNote() });
  for (let round = 0; round < (baseline ? Number(process.env.PERF_PAIRS ?? 5) + 1 : 1); round++) for (const build of builds) {
    distribution = build.dist;
    await page.goto(ORIGIN);
    await page.waitForFunction(() => !!window.__tessera);
    await page.evaluate(async ({ path, text, mode }) => {
      const app = window.__tessera!;
      await app.metadata.ready;
      app.settings.set('appearance', 'theme', 'light');
      app.settings.set('appearance', 'themeName', '');
      await app.vault.modify(path, text);
      await app.workspace.openFile(path, { state: { mode } });
    }, { path: BIG, text: bigNote(), mode: MODE });
    await expect(page.locator('.cm-content')).toBeVisible();
    if (MODE === 'visual') await expect(page.locator('.is-visual-mode')).toHaveAttribute('data-visual-ready', 'true');
    await page.evaluate(async () => {
      await document.fonts.ready;
      const app = window.__tessera!;
      await (app.metadata as unknown as { idle(): Promise<void> }).idle();
      const view = app.workspace.activeEditor()!.cm;
      view.dispatch({ selection: { anchor: view.state.doc.length }, scrollIntoView: true });
      view.focus();
    });
    expect(await page.evaluate(() => window.__tessera!.vault.markdownFiles().length)).toBe(10_000);
    await page.waitForTimeout(1000);
    expect(await page.evaluate(() => window.__tessera!.workspace.activeEditor()!.cm.state.doc.toString())).toBe(bigNote());
    // Matching measured line heights keeps virtualization from changing the timed DOM workload.
    for (const offset of [120, 80, 40, 0]) {
      await page.evaluate((offset) => {
        const view = window.__tessera!.workspace.activeEditor()!.cm;
        view.dispatch({ selection: { anchor: view.state.doc.line(view.state.doc.lines - offset).to }, scrollIntoView: true });
      }, offset);
      await page.waitForTimeout(250);
    }
    await page.evaluate(() => {
      const view = window.__tessera!.workspace.activeEditor()!.cm;
      view.scrollDOM.scrollTop = view.scrollDOM.scrollHeight;
      (view as unknown as { measure(): void }).measure();
    });
    await page.waitForTimeout(500);
    const profiler = process.env.PERF_PROFILE ? await page.context().newCDPSession(page) : null;
    if (profiler) {
      await profiler.send('Profiler.enable');
      await profiler.send('Profiler.setSamplingInterval', { interval: 100 });
      await profiler.send('Profiler.start');
    }
    const typing = await page.evaluate(async () => {
      const view = window.__tessera!.workspace.activeEditor()!.cm;
      const shape = { width: view.dom.clientWidth, height: view.dom.clientHeight, lines: view.dom.querySelectorAll('.cm-line').length, ranges: view.visibleRanges };
      const times: number[] = [];
      const dispatch: number[] = [];
      const measure: number[] = [];
      const layout: number[] = [];
      for (let i = 0; i < 60; i++) {
        const start = performance.now();
        view.dispatch(view.state.replaceSelection(i % 10 === 9 ? ' ' : 'x'), { userEvent: 'input.type' });
        const dispatched = performance.now();
        (view as unknown as { measure(): void }).measure();
        const measured = performance.now();
        (view as unknown as { observer: { flush(): void } }).observer.flush();
        void view.dom.offsetHeight;
        const done = performance.now();
        times.push(done - start);
        dispatch.push(dispatched - start);
        measure.push(measured - dispatched);
        layout.push(done - measured);
        if (i % 10 === 9) await new Promise((r) => setTimeout(r, 30));
      }
      const sorted = [...times].sort((a, b) => a - b);
      const median = (values: number[]) => [...values].sort((a, b) => a - b)[30];
      return { median: sorted[30], p90: sorted[54], samples: times, shape, phases: { dispatch: median(dispatch), measure: median(measure), layout: median(layout) } };
    });
    if (baseline) {
      if (build.label === 'parent') parentShape = typing.shape;
      else expect(typing.shape, 'Matching editor geometry and rendered ranges').toEqual(parentShape);
    }
    console.log('LIVE_TYPING ' + JSON.stringify({ mode: MODE, label: baseline ? `${build.label}-${round || 'warmup'}` : build.label, ...typing }));
    if (profiler) {
      const { profile } = await profiler.send('Profiler.stop');
      await info.attach('typing-profile', { body: JSON.stringify(profile), contentType: 'application/json' });
      const time = new Map<number, number>();
      profile.samples?.forEach((id, i) => time.set(id, (time.get(id) ?? 0) + (profile.timeDeltas?.[i] ?? 0)));
      console.log('PROFILE ' + JSON.stringify(profile.nodes.map((node) => ({ ...node.callFrame, us: time.get(node.id) ?? 0 })).sort((a, b) => b.us - a.us).slice(0, 25)));
      await profiler.detach();
    }
    await info.attach(`live-typing-${build.label}-${round}`, { body: JSON.stringify(typing), contentType: 'application/json' });
    expect(typing.samples).toHaveLength(60);
  }
});
