// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ChangeSet, EditorState, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { history, undo as cmUndo } from '@codemirror/commands';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DocRegistry, type DocPeer } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';
import { replaceQuery, scanText, type Needle } from '@/core/replace/pattern';
import { applyEdits, type FileSnapshot } from '@/core/replace/plan';
import { replacementFor } from '@/core/replace/substitute';
import { editsToSource, toLF } from '@/core/replace/eol';
import { readNote } from '@/features/panes/shared/bulk/engine';
import { runReplace, undoReplace, type RunInput } from '@/features/panes/replace/runReplace';

const guards = { skipCode: true, skipLinks: true };
const progress = () => {};
const go = () => ({ cancelled: false });

function needleOf(q: string): Needle {
  const r = replaceQuery(q, { matchCase: false, matchAccents: false });
  if (!r.ok) throw new Error(r.reason);
  return r.needle;
}

async function setup(files: Record<string, string>, leaves: Record<string, { editor: { cm: EditorView } }[]> = {}) {
  const vault = new Vault(new MemoryFS('t', files));
  await vault.load();
  const app = { vault, ui: { notice: () => {} }, workspace: { leavesForFile: (p: string) => leaves[p] ?? [] } } as unknown as App;
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  return { app, vault, docs };
}

/** Snapshots every listed note as the preview would, choosing the hits `pick` keeps. */
async function snapshot(app: App, paths: string[], needle: Needle, pick: (i: number, path: string) => boolean = () => true) {
  const files = new Map<string, FileSnapshot>();
  for (const p of paths) {
    const got = await readNote(app, p);
    if (!got) continue;
    // The preview reads notes in the editor's coordinates: "\n" line breaks.
    const text = toLF(got.text).lf;
    const occ = scanText(text, needle, guards).occ;
    const include = occ.map((_, i) => i).filter((i) => pick(i, p));
    if (include.length) files.set(p, { text, occ, include });
  }
  return files;
}

const input = (needle: Needle, files: Map<string, FileSnapshot>, template = 'seal'): RunInput => ({ needle, guards, opts: { template, preserveCase: false }, files });

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = ['otter', 'Otter', 'ötter', 'river', 'résumé', 'kelp', 'Straße', '😀', 'reef', 'shoal'];
function randomDoc(r: () => number): string {
  const eol = r() < 0.4 ? '\r\n' : '\n';
  const w = () => WORDS[Math.floor(r() * WORDS.length)];
  const lines: string[] = [];
  if (r() < 0.4) lines.push('---', `otter: ${w()}`, `title: ${w()} ${w()}`, '---');
  for (let i = 0, n = 2 + Math.floor(r() * 10); i < n; i++) {
    const k = r();
    if (k < 0.1) lines.push('```', `${w()} ${w()}`, '```');
    else if (k < 0.2) lines.push(`[[${w()}|${w()}]] \`${w()}\` ${w()}`);
    else lines.push(Array.from({ length: 1 + Math.floor(r() * 8) }, w).join(' '));
  }
  const t = lines.join(eol);
  return r() < 0.5 ? t + eol : t;
}

describe('replace run', () => {
  it('replaces the chosen hits in closed notes and undoes them byte for byte (random vaults)', async () => {
    const r = rng(3);
    for (let round = 0; round < 25; round++) {
      const files: Record<string, string> = {};
      for (let i = 0; i < 12; i++) files[`n${i}.md`] = randomDoc(r);
      const { app, vault } = await setup(files);
      const needle = needleOf(r() < 0.5 ? 'otter' : '/(ö|o)tter/');
      const template = needle.kind === 'regex' ? '[$1]' : 'sea lion';
      const snap = await snapshot(app, Object.keys(files), needle, () => r() < 0.7);
      const report = await runReplace(app, input(needle, snap, template), progress, go());
      expect(report.changed).toEqual([]);
      expect(report.failed).toEqual([]);
      for (const [p, original] of Object.entries(files)) {
        const s = snap.get(p);
        const t = toLF(original);
        const want = s
          ? applyEdits(original, editsToSource(t, s.include.map((i) => ({ from: s.occ[i].start, to: s.occ[i].end, insert: replacementFor(needle, t.lf, s.occ[i], { template, preserveCase: false }) }))))
          : original;
        expect(await vault.read(p)).toBe(want);
      }
      const u = await undoReplace(app, report.journal);
      expect(u.refused).toEqual([]);
      for (const [p, original] of Object.entries(files)) expect(await vault.read(p)).toBe(original);
    }
  });

  it('skips and reports a note whose chosen hit changed since the preview, and replaces the rest', async () => {
    const { app, vault } = await setup({ 'a.md': 'otter one\n', 'b.md': 'otter two\n', 'c.md': 'otter three\n' });
    const needle = needleOf('otter');
    const snap = await snapshot(app, ['a.md', 'b.md', 'c.md'], needle);
    await vault.modify('b.md', 'oter two\n');
    // An edit on another line moves the hit but keeps it.
    await vault.modify('c.md', 'added\notter three\n');
    const report = await runReplace(app, input(needle, snap), progress, go());
    expect(report.changed).toEqual(['b.md']);
    expect(report).toMatchObject({ notes: 2, matches: 2 });
    expect(await vault.read('a.md')).toBe('seal one\n');
    expect(await vault.read('b.md')).toBe('oter two\n');
    expect(await vault.read('c.md')).toBe('added\nseal three\n');
  });

  it('reports a note that fails to write and leaves it unchanged', async () => {
    const { app, vault } = await setup({ 'a.md': 'otter\n', 'b.md': 'otter\n' });
    const needle = needleOf('otter');
    const snap = await snapshot(app, ['a.md', 'b.md'], needle);
    const fs = vault.fs as unknown as { writeText: (p: string, d: string) => Promise<unknown> };
    const write = fs.writeText.bind(fs);
    fs.writeText = (p, d) => (p === 'b.md' ? Promise.reject(new Error('disk full')) : write(p, d));
    const report = await runReplace(app, input(needle, snap), progress, go());
    expect(report.failed).toEqual([{ path: 'b.md', message: 'disk full' }]);
    expect(await vault.read('a.md')).toBe('seal\n');
    expect(await vault.read('b.md')).toBe('otter\n');
  });

  it('refuses to undo a note edited after the replace and restores the others', async () => {
    const { app, vault } = await setup({ 'a.md': 'otter\n', 'b.md': 'otter\n' });
    const needle = needleOf('otter');
    const report = await runReplace(app, input(needle, await snapshot(app, ['a.md', 'b.md'], needle)), progress, go());
    await vault.modify('b.md', 'seal, then edited\n');
    const u = await undoReplace(app, report.journal);
    expect(u).toEqual({ restored: 1, refused: ['b.md'] });
    expect(await vault.read('a.md')).toBe('otter\n');
    expect(await vault.read('b.md')).toBe('seal, then edited\n');
  });

  it('stops between notes when cancelled', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 40; i++) files[`n${String(i).padStart(2, '0')}.md`] = `otter ${i}\n`;
    const { app, vault } = await setup(files);
    const needle = needleOf('otter');
    const cancel = { cancelled: false };
    const report = await runReplace(app, input(needle, await snapshot(app, Object.keys(files), needle)), (p) => { if (p.done >= 8) cancel.cancelled = true; }, cancel);
    expect(report.cancelled).toBe(true);
    expect(report.notes).toBe(8);
    expect(await vault.read('n07.md')).toBe('seal 7\n');
    expect(await vault.read('n08.md')).toBe('otter 8\n');
  });

  it('changes an open note with unsaved edits through its editor, so the editor undo reverts it', async () => {
    const leaves: Record<string, { editor: { cm: EditorView } }[]> = {};
    const { app, vault, docs } = await setup({ 'open.md': 'otter on disk\n' }, leaves);
    const model = docs.acquire('open.md');
    await model.loaded;
    // A minimal editor tab: local edits go to the shared document, remote ones stay out of history.
    let view!: EditorView;
    const peer: DocPeer = {
      applyRemote: (c: ChangeSet) => view.dispatch({ changes: c, annotations: Transaction.addToHistory.of(false) }),
      applyReload: () => {},
    };
    model.peers.add(peer);
    view = new EditorView({
      state: EditorState.create({
        doc: model.doc,
        extensions: [history(), EditorView.updateListener.of((u) => { if (u.docChanged && u.transactions.some((t) => t.annotation(Transaction.addToHistory) !== false)) model.applyLocal(peer, u.changes, u.state.doc); })],
      }),
    });
    leaves['open.md'] = [{ editor: { cm: view } }];
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'typed otter\n' } });
    expect(model.dirty).toBe(true);

    const needle = needleOf('otter');
    const snap = await snapshot(app, ['open.md'], needle);
    expect(snap.get('open.md')!.occ).toHaveLength(2);
    const report = await runReplace(app, input(needle, snap), progress, go());
    expect(report.notes).toBe(1);
    expect(view.state.doc.toString()).toBe('seal on disk\ntyped seal\n');
    expect(model.doc.toString()).toBe('seal on disk\ntyped seal\n');
    await model.flush();
    expect(await vault.read('open.md')).toBe('seal on disk\ntyped seal\n');

    cmUndo(view);
    expect(view.state.doc.toString()).toBe('otter on disk\ntyped otter\n');
    expect(model.doc.toString()).toBe('otter on disk\ntyped otter\n');
    view.destroy();
  });

  it('undoes an open note through the shared document when no editor shows it', async () => {
    const { app, docs } = await setup({ 'open.md': 'otter\n' });
    const model = docs.acquire('open.md');
    await model.loaded;
    const needle = needleOf('otter');
    const report = await runReplace(app, input(needle, await snapshot(app, ['open.md'], needle)), progress, go());
    expect(model.doc.toString()).toBe('seal\n');
    expect(await undoReplace(app, report.journal)).toEqual({ restored: 1, refused: [] });
    expect(model.doc.toString()).toBe('otter\n');
  });
});
