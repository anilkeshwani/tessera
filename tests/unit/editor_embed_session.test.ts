// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeSet } from '@codemirror/state';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DEFAULT_SETTINGS } from '@/core/settings';
import { DocRegistry, type DocPeer } from '@/editor/doc/registry';
import { EmbedSession, type SessionExit } from '@/editor/embed/session';

const SOURCE = '# Source\n\nIntro.\n\n## Part\n\nPart body.\n\n## Next\n\nNext body ^n1\n';

async function setup(files: Record<string, string>) {
  const vault = new Vault(new MemoryFS('t', files));
  await vault.load();
  const notices: string[] = [];
  const app = {
    vault,
    settings: { store: structuredClone(DEFAULT_SETTINGS), data: () => ({}) },
    metadata: { resolve: () => null, on: () => () => {}, getCache: () => null },
    ui: { notice: (m: string) => notices.push(m) },
    workspace: { openLink: async () => null },
  } as unknown as App;
  return { vault, app, notices, docs: new DocRegistry(app) };
}

const sessions: EmbedSession[] = [];
afterEach(() => {
  for (const s of sessions.splice(0)) s.destroy();
  document.body.replaceChildren();
});

function open(app: App, docs: DocRegistry, path: string, subpath: string, exits: SessionExit[] = []): EmbedSession {
  const s = new EmbedSession({
    app, docs, path, subpath, depth: 1, chain: ['Host.md'],
    openSource: () => {}, onExit: (how) => exits.push(how), onResize: () => {}, setNestedEditor: () => {},
  });
  document.body.append(s.dom);
  sessions.push(s);
  return s;
}

/** A second view of the same file, like a split. */
function otherView(docs: DocRegistry, path: string) {
  const m = docs.acquire(path);
  const peer: DocPeer & { remote: number } = { remote: 0, applyRemote() { this.remote++; }, applyReload() { this.remote++; } };
  m.peers.add(peer);
  return { model: m, peer, type: (at: number, insert: string) => m.applyLocal(peer, ChangeSet.of([{ from: at, insert }], m.doc.length)) };
}

describe('embed editor as a document peer', () => {
  it('loads a note that is not open, edits only its range and saves through the model', async () => {
    const { app, docs, vault } = await setup({ 'Source.md': SOURCE });
    expect(docs.get('Source.md')).toBeUndefined();
    const s = open(app, docs, 'Source.md', '#Part');
    expect(await s.ready).toBe(true);
    expect(docs.get('Source.md')).toBeDefined();
    expect(s.rangeText).toBe('## Part\n\nPart body.');
    const v = s.view!;
    v.dispatch({ changes: { from: v.state.doc.length, insert: ' Edited.' }, userEvent: 'input.type' });
    expect(docs.get('Source.md')!.text()).toBe(SOURCE.replace('Part body.', 'Part body. Edited.'));
    await docs.flushAll();
    expect(await vault.read('Source.md')).toBe(SOURCE.replace('Part body.', 'Part body. Edited.'));
  });

  it('releases the model on close: flushes it and drops it from the registry', async () => {
    const { app, docs, vault } = await setup({ 'Source.md': SOURCE });
    const s = open(app, docs, 'Source.md', '');
    await s.ready;
    s.view!.dispatch({ changes: { from: 0, insert: 'X' } });
    s.destroy();
    await vi.waitFor(() => expect(docs.get('Source.md')).toBeUndefined());
    expect(await vault.read('Source.md')).toBe('X' + SOURCE);
  });

  it('closing leaves a model that another view holds open', async () => {
    const { app, docs } = await setup({ 'Source.md': SOURCE });
    const other = otherView(docs, 'Source.md');
    await other.model.loaded;
    const s = open(app, docs, 'Source.md', '#Part');
    await s.ready;
    expect(docs.get('Source.md')).toBe(other.model);
    s.destroy();
    await other.model.flush();
    expect(docs.get('Source.md')).toBe(other.model);
    expect(other.model.disposed).toBe(false);
  });

  it('sends its edits to the other view and takes in the edits made there', async () => {
    const { app, docs } = await setup({ 'Source.md': SOURCE });
    const other = otherView(docs, 'Source.md');
    await other.model.loaded;
    const s = open(app, docs, 'Source.md', '#Part');
    await s.ready;
    s.view!.dispatch({ changes: { from: s.view!.state.doc.length, insert: '!' } });
    expect(other.peer.remote).toBe(1);
    // Before, inside and after the range.
    other.type(0, 'Top. ');
    other.type(other.model.doc.toString().indexOf('Part body'), 'More ');
    other.type(other.model.doc.length, 'Tail.\n');
    expect(s.rangeText).toBe('## Part\n\nMore Part body.!');
  });

  it('two editors of the same range stay consistent', async () => {
    const { app, docs } = await setup({ 'Source.md': SOURCE });
    const a = open(app, docs, 'Source.md', '#Part');
    const b = open(app, docs, 'Source.md', '#Part');
    await Promise.all([a.ready, b.ready]);
    a.view!.dispatch({ changes: { from: a.view!.state.doc.length, insert: ' A' } });
    b.view!.dispatch({ changes: { from: 0 + '## Part\n\n'.length, insert: 'B ' } });
    expect(a.rangeText).toBe('## Part\n\nB Part body. A');
    expect(b.rangeText).toBe(a.rangeText);
  });

  it('keeps the heading line and the block id from being edited inside the embed', async () => {
    const { app, docs } = await setup({ 'Source.md': SOURCE });
    const h = open(app, docs, 'Source.md', '#Part');
    const b = open(app, docs, 'Source.md', '#^n1');
    await Promise.all([h.ready, b.ready]);
    h.view!.dispatch({ changes: { from: 3, insert: 'X' } });
    expect(h.rangeText.startsWith('## Part\n')).toBe(true);
    b.view!.dispatch({ changes: { from: b.rangeText.length - 2, to: b.rangeText.length } });
    expect(b.rangeText).toBe('Next body ^n1');
    b.view!.dispatch({ changes: { from: 0, insert: 'The ' } });
    expect(docs.get('Source.md')!.text()).toContain('The Next body ^n1');
  });

  it('closes when its heading is deleted elsewhere', async () => {
    const { app, docs } = await setup({ 'Source.md': SOURCE });
    const other = otherView(docs, 'Source.md');
    await other.model.loaded;
    const exits: SessionExit[] = [];
    const s = open(app, docs, 'Source.md', '#Part', exits);
    await s.ready;
    const at = other.model.doc.toString().indexOf('## Part');
    other.model.applyLocal(other.peer, ChangeSet.of([{ from: at, to: at + 3 }], other.model.doc.length));
    expect(exits).toEqual(['gone']);
  });

  it('keeps CRLF line breaks on disk', async () => {
    const crlf = SOURCE.replace(/\n/g, '\r\n');
    const { app, docs, vault } = await setup({ 'Source.md': crlf });
    const s = open(app, docs, 'Source.md', '#Part');
    await s.ready;
    expect(s.rangeText).toBe('## Part\n\nPart body.');
    s.view!.dispatch({ changes: { from: s.rangeText.length, insert: '\nSecond line.' } });
    await docs.flushAll();
    expect(await vault.read('Source.md')).toBe(crlf.replace('Part body.', 'Part body.\r\nSecond line.'));
  });

  it('reports a missing target or a load error instead of opening', async () => {
    const { app, docs } = await setup({ 'Source.md': SOURCE });
    const missing = open(app, docs, 'Source.md', '#Nope');
    expect(await missing.ready).toBe(false);
    expect(missing.error).toMatch(/not found/);
    const broken = open(app, docs, 'Gone.md', '');
    expect(await broken.ready).toBe(false);
    expect(broken.error).toMatch(/could not be opened/);
  });
});
