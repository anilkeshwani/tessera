// @vitest-environment happy-dom
import { budgetMs } from '../timingBudget';
import { describe, expect, it } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';
import { findOccurrences, replaceQuery, scanText, type Needle } from '@/core/replace/pattern';
import { applyEdits, replaceInText, type FileSnapshot } from '@/core/replace/plan';
import { editsToSource, toLF, toSource } from '@/core/replace/eol';
import { fold } from '@/core/search/fold';
import { readNote } from '@/features/panes/shared/bulk/engine';
import { RegexScanner, type WorkerLike } from '@/features/panes/replace/regexScanner';
import { runReplace, undoReplace, type RunInput } from '@/features/panes/replace/runReplace';

const guards = { skipCode: true, skipLinks: true };
const progress = () => {};
const go = () => ({ cancelled: false });
const opts = { template: 'seal', preserveCase: false };

function needleOf(q: string): Needle {
  const r = replaceQuery(q, { matchCase: false, matchAccents: false });
  if (!r.ok) throw new Error(r.reason);
  return r.needle;
}

async function setup(files: Record<string, string>) {
  const vault = new Vault(new MemoryFS('t', files));
  await vault.load();
  const app = { vault, ui: { notice: () => {} }, workspace: { leavesForFile: () => [] } } as unknown as App;
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  return { app, vault, docs };
}

async function snapshot(app: App, paths: string[], needle: Needle) {
  const files = new Map<string, FileSnapshot>();
  for (const p of paths) {
    const got = await readNote(app, p);
    if (!got) continue;
    const text = toLF(got.text).lf;
    const occ = scanText(text, needle, guards).occ;
    if (occ.length) files.set(p, { text, occ, include: occ.map((_, i) => i) });
  }
  return files;
}

const input = (needle: Needle, files: Map<string, FileSnapshot>, extra: Partial<RunInput> = {}): RunInput => ({ needle, guards, opts, files, ...extra });

/** Calls `after` once, right after the first read of `path` resolves, before the caller sees the text. */
function onFirstRead(vault: Vault, path: string, after: () => Promise<unknown>) {
  const fs = vault.fs as unknown as { readText: (p: string) => Promise<string> };
  const read = fs.readText.bind(fs);
  let done = false;
  fs.readText = async (p) => {
    const text = await read(p);
    if (p === path && !done) {
      done = true;
      await after();
    }
    return text;
  };
}

describe('replace review fixes', () => {
  // 1. A closed note edited or renamed between the read and the write is not overwritten.
  it('skips a closed note edited between its read and its write', async () => {
    const { app, vault } = await setup({ 'a.md': 'otter\n', 'b.md': 'otter\n' });
    const needle = needleOf('otter');
    const snap = await snapshot(app, ['a.md', 'b.md'], needle);
    const raw = vault.fs as unknown as { writeText: (p: string, d: string) => Promise<unknown> };
    const write = raw.writeText.bind(raw);
    onFirstRead(vault, 'b.md', () => write('b.md', 'otter, edited elsewhere\n'));
    const r = await runReplace(app, input(needle, snap), progress, go());
    expect(r.changed).toEqual(['b.md']);
    expect(await vault.read('a.md')).toBe('seal\n');
    expect(await vault.read('b.md')).toBe('otter, edited elsewhere\n');
  });

  it('never recreates a note renamed between its read and its write', async () => {
    const { app, vault } = await setup({ 'b.md': 'otter\n' });
    const needle = needleOf('otter');
    const snap = await snapshot(app, ['b.md'], needle);
    onFirstRead(vault, 'b.md', () => vault.rename('b.md', 'c.md'));
    const r = await runReplace(app, input(needle, snap), progress, go());
    expect(r.missing).toEqual(['b.md']);
    expect(vault.get('b.md')).toBeUndefined();
    expect(await vault.read('c.md')).toBe('otter\n');
  });

  it('undo never recreates or overwrites a closed note renamed or edited during the undo', async () => {
    const { app, vault } = await setup({ 'a.md': 'otter\n', 'b.md': 'otter\n' });
    const needle = needleOf('otter');
    const report = await runReplace(app, input(needle, await snapshot(app, ['a.md', 'b.md'], needle)), progress, go());
    onFirstRead(vault, 'b.md', () => vault.rename('b.md', 'c.md'));
    const u = await undoReplace(app, report.journal);
    expect(u).toEqual({ restored: 1, refused: ['b.md'] });
    expect(vault.get('b.md')).toBeUndefined();
    expect(await vault.read('c.md')).toBe('seal\n');
    expect(await vault.read('a.md')).toBe('otter\n');
  });

  // 2. Regex scans run in a worker that is terminated when a note runs over its budget.
  function fakeWorkers(hang: (text: string) => boolean) {
    const made: { terminated: boolean }[] = [];
    const spawn = (): WorkerLike => {
      const state = { terminated: false };
      made.push(state);
      const w: WorkerLike = {
        onmessage: null,
        onerror: null,
        terminate: () => (state.terminated = true),
        postMessage(m) {
          const { id, texts, needle, guards: g } = m as { id: number; texts: string[]; needle: Needle; guards: typeof guards };
          (async () => {
            for (const t of texts) {
              await new Promise((r) => setTimeout(r, 1));
              if (state.terminated || hang(t)) return;
              w.onmessage?.({ data: { id, scan: scanText(t, needle, g) } });
            }
          })();
        },
      };
      queueMicrotask(() => w.onmessage?.({ data: { ready: true } }));
      return w;
    };
    return { made, spawn };
  }

  it('reports a note the regex runs too long on and scans the rest in a fresh worker', async () => {
    const f = fakeWorkers((t) => t.includes('aaaa'));
    const sc = new RegexScanner({ budgetMs: 40, startupMs: 0, spawn: f.spawn });
    const needle = needleOf('/x|(a+)+$/');
    const out = await sc.scan(['x1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa!', 'x2 x3'], needle, guards);
    expect(out[0]).toMatchObject({ occ: [{ start: 0, end: 1 }] });
    expect(out[1]).toBe('timeout');
    expect(out[2]).toMatchObject({ occ: [{ start: 0 }, { start: 3 }] });
    expect(sc.killed).toBe(1);
    expect(f.made[0].terminated).toBe(true);
    sc.dispose();
  });

  it('cancel stops a hung scan at once', async () => {
    const f = fakeWorkers(() => true);
    const sc = new RegexScanner({ budgetMs: 60_000, startupMs: 0, spawn: f.spawn });
    const p = sc.scan(['a', 'b'], needleOf('/a/'), guards);
    await new Promise((r) => setTimeout(r, 10));
    const t0 = Date.now();
    sc.cancel();
    expect(await p).toEqual(['cancelled', 'cancelled']);
    expect(Date.now() - t0).toBeLessThan(budgetMs(50));
    expect(f.made[0].terminated).toBe(true);
  });

  it('a replace run skips and reports the note the regex timed out on', async () => {
    const { app, vault } = await setup({ 'a.md': 'x\n', 'slow.md': 'x aaaaaaaaaaaaaaaaaaaa!\n' });
    const needle = needleOf('/x|(a+)+$/');
    const snap = await snapshot(app, ['a.md', 'slow.md'], needle);
    const f = fakeWorkers((t) => t.includes('aaaa'));
    const sc = new RegexScanner({ budgetMs: 40, startupMs: 0, spawn: f.spawn });
    const r = await runReplace(app, input(needle, snap, { scanner: sc }), progress, go());
    expect(r.slow).toEqual(['slow.md']);
    expect(await vault.read('a.md')).toBe('seal\n');
    expect(await vault.read('slow.md')).toBe('x aaaaaaaaaaaaaaaaaaaa!\n');
    sc.dispose();
  });

  // 3. Folded characters: no partial or duplicate source ranges.
  it('does not match part of a ligature or a sharp s, and never returns overlapping hits', () => {
    const t = (v: string): Needle => ({ kind: 'term', value: v, phrase: false, cs: false, exact: false });
    expect(findOccurrences('ﬃ', t('f'))).toEqual([]);
    expect(findOccurrences('Straße', t('s'))).toEqual([{ start: 0, end: 1 }]);
    expect(findOccurrences('Straße', t('ss'))).toEqual([{ start: 4, end: 5 }]);
    expect(findOccurrences('oﬃce', t('ffi'))).toEqual([{ start: 1, end: 2 }]);
    // Property: hits are sorted, disjoint, and each source slice folds to exactly the needle.
    const alphabet = ['f', 'i', 'ﬃ', 'ﬁ', 's', 'ß', 'S', 'é', 'é', ' ', '…', '.', 'æ', 'a'];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let k = 0; k < 2000; k++) {
      const text = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('');
      const value = ['f', 'fi', 'ffi', 's', 'ss', 'e', 'ae', '.', '..', 'i'][Math.floor(rnd() * 10)];
      const hits = findOccurrences(text, t(value));
      for (let i = 0; i < hits.length; i++) {
        if (i) expect(hits[i].start).toBeGreaterThanOrEqual(hits[i - 1].end);
        expect(fold(text.slice(hits[i].start, hits[i].end))).toBe(fold(value));
      }
    }
  });

  it('rejects overlapping or duplicate chosen hits instead of writing twice', () => {
    const needle = needleOf('f');
    const snap: FileSnapshot = { text: 'ﬃ', occ: [{ start: 0, end: 1 }, { start: 0, end: 1 }], include: [0, 1] };
    expect(replaceInText('ﬃ', snap, needle, guards, opts, snap.occ)).toEqual({ ok: false, reason: 'changed' });
    expect(() => applyEdits('abc', [{ from: 0, to: 2, insert: 'x' }, { from: 1, to: 3, insert: 'y' }])).toThrow(RangeError);
  });

  // 4. Frontmatter keys in flow mappings and explicit keys.
  it('protects keys inside flow mappings and explicit keys in the frontmatter', () => {
    const text = [
      '---',
      'obj: {otter: river, b: otter}',
      'list: [otter: 1, x]',
      'm: {a: {otter: c}}',
      'multi: {',
      '  otter: 2 }',
      '? otter',
      ': v',
      'q: {"otter": x, \'otter\': y}',
      "s: don't otter",
      '---',
      'otter',
      '',
    ].join('\n');
    const s = scanText(text, needleOf('otter'), guards);
    expect(s.left.key).toBe(7);
    const at = s.occ.map((o) => text.slice(o.start - 3, o.end));
    expect(at).toEqual(['b: otter', "'t otter", '---\notter'.slice(-8)]);
  });

  // 5. Reference definitions and nested parentheses in destinations.
  it('protects reference definitions, references and destinations with nested parentheses', () => {
    const text = '[ref]: otter.md\n[otter]: x.md\n\nsee [otter], [t][otter] and [go](otter(a(b)).md) otter\n';
    const s = scanText(text, needleOf('otter'), guards);
    expect(s.left.link).toBe(5);
    expect(s.occ.map((o) => text.slice(o.start - 2, o.end))).toEqual([') otter']);
    const all = scanText(text, needleOf('otter'), { skipCode: true, skipLinks: false });
    expect(all.occ.filter((o) => o.link)).toHaveLength(5);
  });

  it('leaves footnote definitions to the replace', () => {
    const text = 'A claim.[^1]\n\n[^1]: otter counts are invented.\n';
    expect(scanText(text, needleOf('otter'), guards)).toMatchObject({ occ: [{ start: text.indexOf('otter') }], left: { link: 0 } });
  });

  // 6. One coordinate system: "\n" offsets mapped onto "\r\n" text.
  it('maps "\\n" offsets onto "\\r\\n" text and keeps mixed line endings', () => {
    const src = 'a\r\nb\nc\r\nd';
    const t = toLF(src);
    expect(t.lf).toBe('a\nb\nc\nd');
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((p) => toSource(t, p))).toEqual([0, 1, 3, 4, 5, 6, 8, 9]);
    expect(applyEdits(src, editsToSource(t, [{ from: 2, to: 3, insert: 'B' }, { from: 6, to: 7, insert: 'D' }]))).toBe('a\r\nB\nc\r\nD');
  });

  it('replaces in a CRLF note that was opened after the preview, keeping its line endings', async () => {
    const { app, vault, docs } = await setup({ 'w.md': 'one\r\notter\r\nthree otter\r\n' });
    const needle = needleOf('otter');
    const snap = await snapshot(app, ['w.md'], needle);
    const model = docs.acquire('w.md');
    await model.loaded;
    const r = await runReplace(app, input(needle, snap), progress, go());
    expect(r.changed).toEqual([]);
    expect(model.doc.toString()).toBe('one\nseal\nthree seal\n');
    await model.flush();
    expect(await vault.read('w.md')).toBe('one\r\nseal\r\nthree seal\r\n');
  });

  it('replaces in a closed CRLF note at the previewed places', async () => {
    const { app, vault } = await setup({ 'w.md': 'one\r\notter\nthree otter\r\n' });
    const needle = needleOf('otter');
    const r = await runReplace(app, input(needle, await snapshot(app, ['w.md'], needle)), progress, go());
    expect(r.matches).toBe(2);
    expect(await vault.read('w.md')).toBe('one\r\nseal\nthree seal\r\n');
  });

  // 7. Undo of an open-document replace restores the note's own line endings.
  it('undo restores a CRLF note replaced through its open document, open or closed', async () => {
    for (const closeFirst of [false, true]) {
      const original = 'otter\r\nkelp otter\r\n';
      const { app, vault, docs } = await setup({ 'w.md': original });
      const model = docs.acquire('w.md');
      await model.loaded;
      const needle = needleOf('otter');
      const report = await runReplace(app, input(needle, await snapshot(app, ['w.md'], needle)), progress, go());
      expect(report.journal[0].viaDoc).toBe(true);
      await model.flush();
      expect(await vault.read('w.md')).toBe('seal\r\nkelp seal\r\n');
      if (closeFirst) {
        docs.release(model);
        await expect.poll(() => docs.get('w.md')).toBeUndefined();
      }
      expect(await undoReplace(app, report.journal)).toEqual({ restored: 1, refused: [] });
      if (!closeFirst) await model.flush();
      expect(await vault.read('w.md')).toBe(original);
    }
  });

  it('undo restores CRLF after a replace that joined every line of an open note', async () => {
    const original = 'otter\r\nkelp';
    const { app, vault, docs } = await setup({ 'w.md': original });
    const model = docs.acquire('w.md');
    await model.loaded;
    const needle = needleOf('/otter\\nkelp/');
    const report = await runReplace(app, input(needle, await snapshot(app, ['w.md'], needle)), progress, go());
    expect(report.matches).toBe(1);
    await model.flush();
    expect(await vault.read('w.md')).toBe('seal');
    docs.release(model);
    await expect.poll(() => docs.get('w.md')).toBeUndefined();
    expect(await undoReplace(app, report.journal)).toEqual({ restored: 1, refused: [] });
    expect(await vault.read('w.md')).toBe(original);
  });

  // 8. Every chosen note gets an outcome.
  it('reports every chosen note: replaced, changed, missing, unchanged or not reached', async () => {
    const files: Record<string, string> = { 'a.md': 'otter\n', 'del.md': 'otter\n', 'ren.md': 'otter\n', 'same.md': 'otter\n' };
    const { app, vault } = await setup(files);
    const needle = needleOf('otter');
    const snap = await snapshot(app, Object.keys(files), needle);
    await vault.delete('del.md');
    await vault.rename('ren.md', 'moved.md');
    const r = await runReplace(app, input(needle, snap), progress, go());
    expect(r.missing.sort()).toEqual(['del.md', 'ren.md']);
    expect(vault.get('del.md')).toBeUndefined();
    expect(vault.get('ren.md')).toBeUndefined();
    expect(r.journal.map((j) => j.path).sort()).toEqual(['a.md', 'same.md']);

    const same = await setup({ 's.md': 'otter\n' });
    const u = await runReplace(same.app, input(needle, await snapshot(same.app, ['s.md'], needle), { opts: { template: 'otter', preserveCase: false } }), progress, go());
    expect(u.unchanged).toEqual(['s.md']);

    const many: Record<string, string> = {};
    for (let i = 0; i < 20; i++) many[`n${String(i).padStart(2, '0')}.md`] = 'otter\n';
    const big = await setup(many);
    const cancel = { cancelled: false };
    const c = await runReplace(big.app, input(needle, await snapshot(big.app, Object.keys(many), needle)), (p) => { if (p.done >= 8) cancel.cancelled = true; }, cancel);
    const accounted = [...c.journal.map((j) => j.path), ...c.changed, ...c.missing, ...c.slow, ...c.unchanged, ...c.notReached, ...c.failed.map((f) => f.path)];
    expect(accounted.sort()).toEqual(Object.keys(many).sort());
    expect(c.notReached).toHaveLength(12);
  });
});
