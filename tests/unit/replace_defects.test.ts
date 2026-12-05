// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';
import { findOccurrences, replaceQuery, scanText, type Needle } from '@/core/replace/pattern';
import { apply, BulkChanged, BulkMissing, type BulkJob, type Plan } from '@/features/panes/shared/bulk/engine';
import { RegexScanner, NOTE_BUDGET_MS, type WorkerLike } from '@/features/panes/replace/regexScanner';
import { runReplace, undoReplace } from '@/features/panes/replace/runReplace';

const guards = { skipCode: true, skipLinks: true };
const term: Needle = { kind: 'term', value: 'otter', phrase: false, cs: false, exact: false };
const regex: Needle = { kind: 'regex', source: 'otter', cs: false };
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).reverse().forEach((fn) => fn()); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function setup(files: Record<string, string>) {
  const vault = new Vault(new MemoryFS('replace defects', files));
  await vault.load();
  const app = { vault, ui: { notice() {} }, workspace: { leavesForFile: () => [] } } as unknown as App;
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  cleanups.push(() => { docs.dispose(); vault.dispose(); });
  const job: BulkJob = { title: 'Replace', action: 'Replace', done: 'Replaced', undoLabel: 'Undo', unit: ['match', 'matches'], paths: Object.keys(files), transform: (text) => ({ text: text.replaceAll('otter', 'seal'), count: 1 }) };
  const plan: Plan = { items: Object.keys(files).map((path) => ({ path, count: 1, before: '', after: '' })), total: Object.keys(files).length, cache: new Map(), failed: [] };
  return { app, vault, docs, job, plan };
}

function worker(): WorkerLike {
  return { onmessage: null, onerror: null, postMessage: vi.fn(), terminate: vi.fn() };
}

describe('replace defect regressions', () => {
  it('uses Unicode whole-word boundaries in both the preview and the written plan', async () => {
    const text = 'cat scatter cat_ cat2 café cat. 𐐀cat cat\u0301s';
    const q = replaceQuery('cat', { matchCase: false, matchAccents: false, wholeWord: true });
    expect(q.ok).toBe(true);
    if (!q.ok) return;
    const { app, docs } = await setup({ 'Words.md': text });
    const preview = scanText(text, q.needle, guards);
    expect(preview.occ.map((o) => o.start)).toEqual([0, 27]);
    const report = await runReplace(app, {
      needle: q.needle, guards, opts: { template: 'dog', preserveCase: false },
      files: new Map([['Words.md', { text, occ: preview.occ, include: preview.occ.map((_, i) => i) }]]),
    }, () => {}, { cancelled: false });
    expect(report.matches).toBe(preview.occ.length);
    expect(await app.vault.read('Words.md')).toBe('dog scatter cat_ cat2 café dog. 𐐀cat cat\u0301s');
    expect(findOccurrences(text, { ...term, value: 'cat' })).toHaveLength(7);
    await docs.flushAll();
    docs.get('Words.md')?.announcePending();
  });
  it('keeps the successful journal when a replaced note closes during the same batch', async () => {
    const { app, vault, docs, job, plan } = await setup({ 'a.md': 'otter', 'b.md': 'otter' });
    const a = docs.acquire('a.md');
    const b = docs.acquire('b.md');
    await Promise.all([a.loaded, b.loaded]);
    const calls: string[] = [];
    job.transformAsync = async (text, path) => {
      calls.push(path);
      if (path === 'b.md') {
        await a.flush();
        docs.release(a);
        await vi.waitFor(() => expect(docs.get('a.md')).toBeUndefined());
      }
      return job.transform(text, path);
    };
    const result = await apply(app, job, plan, () => {}, { cancelled: false });
    expect(calls).toEqual(['a.md', 'b.md']);
    expect(result.journal.map((e) => e.path)).toEqual(['a.md', 'b.md']);
    expect(await undoReplace(app, result.journal)).toEqual({ restored: 2, refused: [] });
    expect(await vault.read('a.md')).toBe('otter');
  });

  it('refuses an open note renamed while its transform waits', async () => {
    const { app, vault, docs, job, plan } = await setup({ 'a.md': 'otter' });
    const a = docs.acquire('a.md');
    await a.loaded;
    job.transformAsync = async (text, path) => {
      await vault.rename(path, 'moved.md');
      return job.transform(text, path);
    };
    const result = await apply(app, job, plan, () => {}, { cancelled: false });
    expect(a.doc.toString()).toBe('otter');
    expect(result.errors[0].error).toBeInstanceOf(BulkMissing);
    expect(result.journal).toEqual([]);
    expect(await vault.read('moved.md')).toBe('otter');
  });

  it('refuses a different model registered at the same path during a scan', async () => {
    const { app, docs, job, plan } = await setup({ 'a.md': 'otter' });
    const a = docs.acquire('a.md');
    await a.loaded;
    job.transformAsync = async (text, path) => {
      docs.release(a);
      await vi.waitFor(() => expect(docs.get(path)).toBeUndefined());
      await docs.acquire(path).loaded;
      return job.transform(text, path);
    };
    const result = await apply(app, job, plan, () => {}, { cancelled: false });
    expect(result.errors[0].error).toBeInstanceOf(BulkChanged);
    expect(result.journal).toEqual([]);
    expect(docs.get('a.md')!.doc.toString()).toBe('otter');
  });

  it('refuses a replaced vault entry even if a rename returns to the same path', async () => {
    const { app, vault, docs, job, plan } = await setup({ 'a.md': 'otter' });
    const a = docs.acquire('a.md');
    await a.loaded;
    job.transformAsync = async (text, path) => {
      await vault.rename(path, 'moved.md');
      await vault.rename('moved.md', path);
      return job.transform(text, path);
    };
    const result = await apply(app, job, plan, () => {}, { cancelled: false });
    expect(result.errors[0].error).toBeInstanceOf(BulkMissing);
    expect(a.doc.toString()).toBe('otter');
  });

  it('retries a failed worker once and never scans regexes on the main thread', async () => {
    const spawn = vi.fn(() => null);
    const sc = new RegexScanner({ spawn });
    cleanups.push(() => sc.dispose());
    expect(await sc.scan(['otter'], regex, guards)).toEqual(['unavailable']);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(await sc.scan(['otter'], term, guards)).toMatchObject([{ occ: [{ start: 0, end: 5 }] }]);
  });

  it('retries a worker load error and resolves queued scans if the retry fails', async () => {
    const workers = [worker(), worker()];
    const spawn = vi.fn(() => workers[spawn.mock.calls.length - 1]);
    const sc = new RegexScanner({ spawn });
    cleanups.push(() => sc.dispose());
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = sc.scan(['otter'], regex, guards);
    const second = sc.scan(['otter'], regex, guards);
    workers[0].onerror?.(new Error('load failed'));
    workers[1].onerror?.(new Error('load failed again'));
    expect(await first).toEqual(['unavailable']);
    expect(await second).toEqual(['unavailable']);
    expect(spawn).toHaveBeenCalledTimes(2);
    workers.forEach((w) => expect(w.terminate).toHaveBeenCalledOnce());
  });

  it('permanently cancels scans after disposal without creating another worker', async () => {
    const w = worker();
    const spawn = vi.fn(() => w);
    const sc = new RegexScanner({ spawn });
    const pending = sc.scan(['otter'], regex, guards);
    sc.dispose();
    expect(await pending).toEqual(['cancelled']);
    expect(await sc.scan(['otter'], term, guards)).toEqual(['cancelled']);
    const later = sc.scan(['otter'], regex, guards);
    sc.cancel();
    expect(await later).toEqual(['cancelled']);
    expect(spawn).toHaveBeenCalledOnce();
  });

  it.each([
    'obj: {"otter":1, value: otter}',
    '?\n  otter\n: otter',
  ])('protects YAML key offsets in %s', (yaml) => {
    const text = `---\n${yaml}\n---\notter`;
    const scan = scanText(text, term, guards);
    expect(scan.left.key).toBe(1);
    expect(scan.occ).toHaveLength(2);
  });

  it.each(['[ref]:\n  otter.md', '[go](<foo)otter.md>)'])('protects the destination in %s', (link) => {
    const scan = scanText(`${link}\notter`, term, guards);
    expect(scan.left.link).toBe(1);
    expect(scan.occ).toHaveLength(1);
  });

  it('finds a full expanded character after rejecting a partial match', () => {
    expect(findOccurrences('sß', { ...term, value: 'ss' })).toEqual([{ start: 1, end: 2 }]);
    expect(findOccurrences('fﬃ', { ...term, value: 'ffi' })).toEqual([{ start: 1, end: 2 }]);
  });

  it('restores CRLF after joining, saving, closing and reopening a note before undo', async () => {
    const original = 'otter\r\nkelp';
    const { app, vault, docs } = await setup({ 'a.md': original });
    const a = docs.acquire('a.md');
    await a.loaded;
    const text = a.doc.toString();
    const needle: Needle = { ...regex, source: 'otter\\nkelp' };
    const result = await runReplace(app, { needle, guards, opts: { template: 'seal', preserveCase: false }, files: new Map([['a.md', { text, occ: scanText(text, needle, guards).occ, include: [0] }]]) }, () => {}, { cancelled: false });
    await a.flush();
    docs.release(a);
    await vi.waitFor(() => expect(docs.get('a.md')).toBeUndefined());
    const reopened = docs.acquire('a.md');
    await reopened.loaded;
    expect(await undoReplace(app, result.journal)).toEqual({ restored: 1, refused: [] });
    await reopened.flush();
    expect(await vault.read('a.md')).toBe(original);
  });

  it.each([undefined, Infinity, NOTE_BUDGET_MS * 10, NaN])('ignores the global and caps an injected budget of %s', async (budgetMs) => {
    vi.useFakeTimers();
    vi.stubGlobal('__tesseraReplaceBudgetMs', NOTE_BUDGET_MS * 10);
    const w = worker();
    const sc = new RegexScanner({ budgetMs, startupMs: 0, spawn: () => w });
    cleanups.push(() => sc.dispose());
    const result = sc.scan(['otter'], regex, guards);
    w.onmessage?.({ data: { ready: true } });
    await vi.advanceTimersByTimeAsync(NOTE_BUDGET_MS);
    expect(w.terminate).toHaveBeenCalledOnce();
    sc.cancel();
    expect(await result).toEqual(['timeout']);
  });

  it('reports a worker that never becomes ready as unavailable after one retry', async () => {
    vi.useFakeTimers();
    const made: WorkerLike[] = [];
    const sc = new RegexScanner({ budgetMs: 10, startupMs: 0, spawn: () => { const w = worker(); made.push(w); return w; } });
    cleanups.push(() => sc.dispose());
    const result = sc.scan(['otter'], regex, guards);
    await vi.advanceTimersByTimeAsync(20);
    expect(await result).toEqual(['unavailable']);
    expect(made).toHaveLength(2);
    made.forEach((w) => expect(w.terminate).toHaveBeenCalledOnce());
  });
});
