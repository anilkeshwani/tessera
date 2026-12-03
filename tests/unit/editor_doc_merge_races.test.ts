// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangeSet } from '@codemirror/state';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DocRegistry, RENAME_WINDOW, type DocModel, type DocPeer } from '@/editor/doc/registry';

const BASE = '# Title\n\nFirst paragraph.\n\nSecond paragraph.\n';

async function setup(files: Record<string, string>) {
  const vault = new Vault(new MemoryFS('t', files));
  await vault.load();
  const notices: string[] = [];
  const app = { vault, ui: { notice: (m: string) => notices.push(m) } } as unknown as App;
  return { vault, app, notices, docs: new DocRegistry(app) };
}

const peer = (): DocPeer => ({ applyRemote() {}, applyReload() {}, onDelete() {} });

function typeAt(m: DocModel, at: number, insert: string): void {
  m.applyLocal(null, ChangeSet.of([{ from: at, insert }], m.doc.length));
}

const conflictCopies = (vault: Vault) => vault.files().filter((f) => f.path.includes('(conflict '));

afterEach(() => vi.useRealTimers());

describe('saves racing external writes', () => {
  it('merges an external write the watcher has not reported yet instead of overwriting it', async () => {
    const { docs, vault, notices } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    typeAt(m, BASE.indexOf('First paragraph') + 'First'.length, ' local');
    // A sync wrote the file and reports it only at the end of its run.
    await vault.fs.writeText('n.md', BASE.replace('Second paragraph.', 'Second, remote.'));
    await m.flush();
    expect(await vault.read('n.md')).toBe('# Title\n\nFirst local paragraph.\n\nSecond, remote.\n');
    expect(m.text()).toBe('# Title\n\nFirst local paragraph.\n\nSecond, remote.\n');
    expect(notices).toEqual([]);
  });

  it('copies an unreported overlapping external write aside before saving over it', async () => {
    const { docs, vault, notices } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    typeAt(m, BASE.indexOf('First paragraph') + 'First'.length, ' mine');
    const remote = BASE.replace('First paragraph.', 'First paragraph, theirs.');
    await vault.fs.writeText('n.md', remote);
    await m.flush();
    await m.flush();
    const copies = conflictCopies(vault);
    expect(copies).toHaveLength(1);
    expect(await vault.read(copies[0].path)).toBe(remote);
    expect(await vault.read('n.md')).toBe(BASE.replace('First paragraph', 'First mine paragraph'));
    expect(notices.join('\n')).toMatch(/overlap/);
  });

  it('does not drop an external change reported while a save is in flight', async () => {
    const { docs, vault } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    typeAt(m, 0, 'X');
    const fs = vault.fs as MemoryFS;
    const write = fs.writeText.bind(fs);
    let once = true;
    fs.writeText = async (p: string, t: string) => {
      const stat = await write(p, t);
      if (once && p === 'n.md') {
        once = false;
        // Another program writes right after us and the watcher reports it before our save returns.
        await write(p, ('X' + BASE).replace('Second paragraph.', 'Second, remote.'));
        void m.onModify();
      }
      return stat;
    };
    await m.flush();
    await vi.waitFor(() => expect(m.text()).toBe(('X' + BASE).replace('Second paragraph.', 'Second, remote.')));
    expect(m.dirty).toBe(false);
  });

  it('pauses saves while a conflict copy cannot be written, then retries', async () => {
    const { docs, vault, notices } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    typeAt(m, BASE.indexOf('First paragraph') + 'First'.length, ' mine');
    const remote = BASE.replace('First paragraph.', 'First paragraph, theirs.');
    await vault.fs.writeText('n.md', remote);
    const create = vault.create.bind(vault);
    let fail = true;
    vault.create = async (p, d) => {
      if (fail) throw new Error('disk full');
      return create(p, d);
    };
    await m.onModify();
    await m.flush();
    expect(notices.join('\n')).toMatch(/could not be merged or copied/);
    expect(await vault.read('n.md')).toBe(remote);
    expect(m.dirty).toBe(true);
    fail = false;
    await m.flush();
    const copies = conflictCopies(vault);
    expect(copies).toHaveLength(1);
    expect(await vault.read(copies[0].path)).toBe(remote);
    expect(await vault.read('n.md')).toBe(m.text());
    expect(m.dirty).toBe(false);
  });
});

describe('delete and re-create of an open dirty note', () => {
  it('merges a same-path re-create (atomic save) instead of overwriting it as deleted', async () => {
    vi.useFakeTimers();
    const { docs, vault, notices } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    m.peers.add(peer());
    typeAt(m, BASE.indexOf('First paragraph') + 'First'.length, ' local');
    await vault.fs.remove('n.md');
    vault.applyExternalChanges([{ type: 'delete', path: 'n.md' }]);
    const remote = BASE.replace('Second paragraph.', 'Second, remote.');
    const stat = await vault.fs.writeText('n.md', remote);
    vault.applyExternalChanges([{ type: 'create', path: 'n.md', stat }]);
    await vi.advanceTimersByTimeAsync(RENAME_WINDOW + 1100);
    const merged = '# Title\n\nFirst local paragraph.\n\nSecond, remote.\n';
    expect(m.text()).toBe(merged);
    expect(await vault.read('n.md')).toBe(merged);
    expect(notices.join('\n')).not.toMatch(/deleted outside/);
    expect(m.missingOnDisk).toBe(false);
  });
});

describe('merge base after renames and deletes', () => {
  it('copies aside a file that reappears with other text after a settled delete', async () => {
    vi.useFakeTimers();
    const { docs, vault } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    m.peers.add(peer());
    typeAt(m, 0, 'X');
    // Saves are held during the rename window, so the reappearing file wins the race to disk.
    await vault.fs.remove('n.md');
    vault.applyExternalChanges([{ type: 'delete', path: 'n.md' }]);
    await vi.advanceTimersByTimeAsync(RENAME_WINDOW + 10);
    expect(m.missingOnDisk).toBe(true);
    const other = 'Something else entirely.\n';
    const stat = await vault.fs.writeText('n.md', other);
    vault.applyExternalChanges([{ type: 'create', path: 'n.md', stat }]);
    await vi.advanceTimersByTimeAsync(1100);
    await m.flush();
    const copies = conflictCopies(vault);
    expect(copies).toHaveLength(1);
    expect(await vault.read(copies[0].path)).toBe(other);
    expect(await vault.read('n.md')).toBe('X' + BASE);
  });

  it('merges an external modify that follows an external rename', async () => {
    const { docs, vault, notices } = await setup({ 'old.md': BASE });
    const m = docs.acquire('old.md');
    await m.loaded;
    m.peers.add(peer());
    typeAt(m, BASE.indexOf('First paragraph') + 'First'.length, ' local');
    await vault.fs.rename('old.md', 'new.md');
    const stat = (await vault.fs.stat('new.md'))!;
    vault.applyExternalChanges([{ type: 'delete', path: 'old.md' }, { type: 'create', path: 'new.md', stat }]);
    await vi.waitFor(() => expect(m.path).toBe('new.md'));
    const stat2 = await vault.fs.writeText('new.md', BASE.replace('Second paragraph.', 'Second, remote.'));
    vault.applyExternalChanges([{ type: 'modify', path: 'new.md', stat: { ...stat2, mtime: stat2.mtime + 1 } }]);
    await m.flush();
    const merged = '# Title\n\nFirst local paragraph.\n\nSecond, remote.\n';
    expect(m.text()).toBe(merged);
    expect(await vault.read('new.md')).toBe(merged);
    expect(notices).toEqual([]);
  });

  it('keeps both texts when an external rename also changed the content', async () => {
    vi.useFakeTimers();
    const { docs, vault } = await setup({ 'old.md': BASE });
    const m = docs.acquire('old.md');
    await m.loaded;
    m.peers.add(peer());
    typeAt(m, 0, 'X');
    await vault.fs.remove('old.md');
    const stat = await vault.fs.writeText('new.md', BASE + 'More.\n');
    vault.applyExternalChanges([{ type: 'delete', path: 'old.md' }, { type: 'create', path: 'new.md', stat }]);
    await vi.advanceTimersByTimeAsync(RENAME_WINDOW + 1100);
    await m.flush();
    expect(m.path).toBe('old.md');
    expect(await vault.read('old.md')).toBe('X' + BASE);
    expect(await vault.read('new.md')).toBe(BASE + 'More.\n');
  });

  it('does not adopt an unrelated empty file when the deleted note was empty on disk', async () => {
    vi.useFakeTimers();
    const { docs, vault } = await setup({ 'n.md': '' });
    const m = docs.acquire('n.md');
    await m.loaded;
    m.peers.add(peer());
    typeAt(m, 0, 'typed');
    await vault.fs.remove('n.md');
    vault.applyExternalChanges([{ type: 'delete', path: 'n.md' }]);
    await vault.create('Untitled.md', '');
    await vi.advanceTimersByTimeAsync(RENAME_WINDOW + 1100);
    await m.flush();
    expect(m.path).toBe('n.md');
    expect(await vault.read('n.md')).toBe('typed');
    expect(await vault.read('Untitled.md')).toBe('');
  });

  it('merges a CRLF file without a spurious conflict and keeps its line endings', async () => {
    const crlf = BASE.replace(/\n/g, '\r\n');
    const { docs, vault, notices } = await setup({ 'n.md': crlf });
    const m = docs.acquire('n.md');
    await m.loaded;
    typeAt(m, BASE.indexOf('First paragraph') + 'First'.length, ' local');
    await vault.fs.writeText('n.md', crlf.replace('Second paragraph.', 'Second, remote.'));
    await m.onModify();
    await m.flush();
    expect(await vault.read('n.md')).toBe('# Title\r\n\r\nFirst local paragraph.\r\n\r\nSecond, remote.\r\n');
    expect(conflictCopies(vault)).toHaveLength(0);
    expect(notices).toEqual([]);
  });

  it('shows one notice when a conflict copy fails during a save', async () => {
    const { docs, vault, notices } = await setup({ 'n.md': BASE });
    const m = docs.acquire('n.md');
    await m.loaded;
    typeAt(m, BASE.indexOf('First paragraph') + 'First'.length, ' mine');
    await vault.fs.writeText('n.md', BASE.replace('First paragraph.', 'First paragraph, theirs.'));
    vault.create = async () => {
      throw new Error('disk full');
    };
    await m.flush();
    expect(notices.filter((n) => /could not be merged or copied/.test(n))).toHaveLength(1);
    expect(notices.filter((n) => /Could not save/.test(n))).toHaveLength(0);
  });
});
