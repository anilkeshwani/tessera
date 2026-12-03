// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeSet, EditorSelection, EditorState, Transaction } from '@codemirror/state';
import { history, undo } from '@codemirror/commands';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DocRegistry, RENAME_WINDOW, editorConflictPath, lineChanges, type DocPeer } from '@/editor/doc/registry';

async function setup(files: Record<string, string>) {
  const vault = new Vault(new MemoryFS('t', files));
  await vault.load();
  const notices: string[] = [];
  const app = { vault, ui: { notice: (m: string) => notices.push(m) } } as unknown as App;
  return { vault, app, notices, docs: new DocRegistry(app) };
}

/** A peer backed by a real EditorState with undo history, like the Markdown view. */
function editorPeer(text: string) {
  const p = {
    state: EditorState.create({ doc: text, extensions: [history()] }),
    deleted: 0,
    renamed: [] as string[],
    applyRemote(c: ChangeSet) {
      p.state = p.state.update({ changes: c, annotations: Transaction.addToHistory.of(false) }).state;
    },
    applyReload(c: ChangeSet) {
      p.state = p.state.update({ changes: c, annotations: Transaction.addToHistory.of(false) }).state;
    },
    onDelete() {
      p.deleted++;
    },
    onRename(path: string) {
      p.renamed.push(path);
    },
  };
  return p as typeof p & DocPeer;
}

/** Types `insert` at `at` in the peer's editor and reports it to the model, as the editor does. */
function type(peer: ReturnType<typeof editorPeer>, model: { applyLocal(p: DocPeer, c: ChangeSet): void }, at: number, insert: string) {
  const tr = peer.state.update({ changes: { from: at, insert }, selection: EditorSelection.cursor(at + insert.length), userEvent: 'input.type' });
  peer.state = tr.state;
  model.applyLocal(peer, tr.changes);
}

const BASE = '# Title\n\nFirst paragraph.\n\nSecond paragraph.\n';

afterEach(() => vi.useRealTimers());

describe('external changes under a dirty buffer', () => {
  it('merges edits in different paragraphs and keeps cursor and undo history', async () => {
    const { docs, vault, notices } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    const p = editorPeer(m.text());
    m.peers.add(p);
    const at = BASE.indexOf('First paragraph') + 'First'.length;
    type(p, m, at, ' local');
    const cursor = p.state.selection.main.head;
    await vault.fs.writeText('n.md', BASE.replace('Second paragraph.', 'Second paragraph, edited remotely.'));
    await m.onModify();

    const merged = '# Title\n\nFirst local paragraph.\n\nSecond paragraph, edited remotely.\n';
    expect(m.text()).toBe(merged);
    expect(p.state.doc.toString()).toBe(merged);
    expect(p.state.selection.main.head).toBe(cursor);
    expect(notices).toEqual([]);
    // Undo removes only the local typing; the merged remote edit stays.
    undo({ state: p.state, dispatch: (tr) => (p.state = tr.state) });
    expect(p.state.doc.toString()).toBe('# Title\n\nFirst paragraph.\n\nSecond paragraph, edited remotely.\n');
    expect(m.dirty).toBe(true);
    await m.flush();
    expect(await vault.read('n.md')).toBe(merged);
  });

  it('keeps the buffer and writes a conflict copy when edits overlap', async () => {
    const { docs, vault, notices } = await setup({ 'dir/n.md': BASE });
    const m = docs.acquire('dir/n.md');
    await m.loaded;
    const p = editorPeer(m.text());
    m.peers.add(p);
    type(p, m, BASE.indexOf('First paragraph') + 'First'.length, ' mine');
    const remote = BASE.replace('First paragraph.', 'First paragraph, theirs.');
    await vault.fs.writeText('dir/n.md', remote);
    await m.onModify();

    expect(m.text()).toBe(BASE.replace('First paragraph', 'First mine paragraph'));
    const copies = vault.files().filter((f) => /^dir\/n \(conflict \d{4}-\d{2}-\d{2} \d{4}\)\.md$/.test(f.path));
    expect(copies).toHaveLength(1);
    expect(await vault.read(copies[0].path)).toBe(remote);
    expect(notices.join('\n')).toMatch(/conflict/);
    await m.flush();
    expect(await vault.read('dir/n.md')).toBe(m.text());
  });

  it('keeps a dirty buffer when the file is deleted outside the app and re-creates it on save', async () => {
    vi.useFakeTimers();
    const { docs, vault, notices } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    const p = editorPeer(m.text());
    m.peers.add(p);
    type(p, m, 0, 'X');
    await vault.fs.remove('n.md');
    vault.applyExternalChanges([{ type: 'delete', path: 'n.md' }]);
    expect(vault.retainOnExternalDelete?.('n.md')).toBe(true);
    expect(p.deleted).toBe(0);
    expect(vault.exists('n.md')).toBe(false);
    await vi.advanceTimersByTimeAsync(RENAME_WINDOW + 1100);
    expect(notices.join('\n')).toMatch(/deleted outside/);
    expect(await vault.read('n.md')).toBe('X' + BASE);
    expect(vault.exists('n.md')).toBe(true);
    expect(m.dirty).toBe(false);
  });

  it('closes a clean buffer on external delete, and an in-app delete always closes', async () => {
    const { docs, vault } = await setup({ 'a.md': 'a', 'b.md': 'b' });
    const a = docs.acquire('a.md');
    const b = docs.acquire('b.md');
    await Promise.all([a.loaded, b.loaded]);
    const pa = editorPeer('a');
    const pb = editorPeer('b');
    a.peers.add(pa);
    b.peers.add(pb);
    await vault.fs.remove('a.md');
    vault.applyExternalChanges([{ type: 'delete', path: 'a.md' }]);
    expect(pa.deleted).toBe(1);
    type(pb, b, 0, '!');
    await vault.delete('b.md', 'permanent');
    expect(pb.deleted).toBe(1);
  });

  it('follows an external rename (delete plus create) of a dirty note', async () => {
    const { docs, vault, notices } = await setup({ 'old.md': BASE });
    const m = docs.acquire('old.md');
    await m.loaded;
    const p = editorPeer(m.text());
    m.peers.add(p);
    type(p, m, 0, 'X');
    await vault.fs.rename('old.md', 'moved/new.md');
    const stat = (await vault.fs.stat('moved/new.md'))!;
    vault.applyExternalChanges([
      { type: 'delete', path: 'old.md' },
      { type: 'create', path: 'moved/new.md', stat },
    ]);
    await vi.waitFor(() => expect(m.path).toBe('moved/new.md'));
    expect(p.renamed).toEqual(['moved/new.md']);
    expect(docs.get('moved/new.md')).toBe(m);
    await m.flush();
    expect(await vault.read('moved/new.md')).toBe('X' + BASE);
    expect(vault.exists('old.md')).toBe(false);
    expect(notices).toEqual([]);
  });

  it('follows an in-app rename of a dirty note', async () => {
    const { docs, vault } = await setup({ 'a.md': 'one' });
    const m = docs.acquire('a.md');
    await m.loaded;
    const p = editorPeer('one');
    m.peers.add(p);
    type(p, m, 3, ' two');
    await vault.rename('a.md', 'b.md');
    expect(m.path).toBe('b.md');
    await m.flush();
    expect(await vault.read('b.md')).toBe('one two');
    expect(vault.exists('a.md')).toBe(false);
  });
});

describe('merge helpers', () => {
  it('lineChanges yields one small change per differing run', () => {
    const a = 'a\nb\nc\nd\n';
    const b = 'a\nB!\nc\nd\ne\n';
    const changes = lineChanges(a, b);
    expect(changes).toEqual([
      { from: 2, to: 3, insert: 'B!' },
      { from: 8, to: 8, insert: 'e\n' },
    ]);
    expect(ChangeSet.of(changes, a.length).apply(EditorState.create({ doc: a }).doc).toString()).toBe(b);
  });

  it('editorConflictPath numbers taken names', () => {
    const when = new Date(2026, 11, 3, 14, 5);
    expect(editorConflictPath('f/Note.md', when, () => false)).toBe('f/Note (conflict 2026-12-03 1405).md');
    expect(editorConflictPath('Note.md', when, (p) => p === 'Note (conflict 2026-12-03 1405).md')).toBe('Note (conflict 2026-12-03 1405) 2.md');
  });
});
