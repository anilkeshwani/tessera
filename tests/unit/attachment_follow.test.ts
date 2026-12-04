// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createEffect, createRoot, createSignal } from 'solid-js';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { planAttachmentMove } from '@/features/attachments/follow';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

async function setup(initial: Record<string, string>, beforeRegistry?: (app: App) => void) {
  const fs = new MemoryFS('Attachment follow', initial);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  settings.set('files', 'attachmentLocation', 'note');
  settings.set('files', 'attachmentsFollowNote', true);
  const metadata = createMetadataCache(vault, settings);
  await metadata.start();
  let modal: Parameters<App['ui']['modal']>[0] | undefined;
  const ui = { modal: vi.fn((options) => { modal = options; return { close() {} }; }), notice: vi.fn() } as unknown as App['ui'];
  const app = { fs, vault, metadata, settings, ui, workspace: { leaves: () => [] } } as unknown as App;
  app.files = createFileManager(app);
  beforeRegistry?.(app);
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  cleanup.push(async () => { await docs.flushAll(); docs.dispose(); setOpenDocs(app, null); metadata.dispose(); vault.dispose(); await settings.flush(); });
  return { app, docs, modal: () => modal! };
}

function showModal(modal: () => Parameters<App['ui']['modal']>[0]) {
  const host = document.createElement('div'); document.body.append(host);
  const dispose = render(() => modal().content(() => {}), host);
  cleanup.push(() => { dispose(); host.remove(); });
  return host;
}

describe('attachments follow a note', () => {
  it('keeps a reactive tab on its registered document throughout a rename', async () => {
    const text = '![photo][p]\n\n[p]: attachments/Tide/photo.png';
    const [path, setPath] = createSignal('Tide.md');
    const { app, docs } = await setup({ 'Tide.md': text, 'attachments/Tide/photo.png': '' }, (app) => {
      cleanup.push(app.vault.on('rename', (entry, from) => { if (from === path()) setPath(entry.path); }));
    });
    let model = docs.acquire('Tide.md');
    await model.loaded;
    const initial = model;
    const dispose = createRoot((dispose) => {
      createEffect(() => {
        const next = path();
        if (model.path === next) return;
        docs.release(model);
        model = docs.acquire(next);
      });
      return dispose;
    });
    cleanup.push(() => { dispose(); docs.release(model); });
    await app.files.rename('Tide.md', 'Harbor.md');
    expect(model).toBe(initial);
    expect(model).toBe(docs.get('Harbor.md'));
    expect(model.doc.toString()).toBe(text.replace('attachments/Tide/', 'attachments/Harbor/'));
  });

  it.each(['undo', 'rollback'] as const)('preserves edits saved during the move on %s', async (action) => {
    const text = '![[attachments/Tide/photo.png]]\n';
    const other = '[[Tide]]\n';
    const { app, modal } = await setup({ 'Tide.md': text, 'Other.md': other, 'attachments/Tide/photo.png': '' });
    const rename = app.vault.rename.bind(app.vault);
    vi.spyOn(app.vault, 'rename').mockImplementation(async (from, to) => {
      const result = await rename(from, to);
      if (from === 'Tide.md') {
        await app.vault.modify(to, await app.vault.read(to) + 'USER EDIT\n');
        await app.vault.modify('Other.md', other + 'BACKLINK EDIT\n');
        if (action === 'rollback') throw new Error('Synthetic move failure');
      }
      return result;
    });
    if (action === 'rollback') await expect(app.files.rename('Tide.md', 'Harbor.md')).rejects.toThrow('Synthetic move failure');
    else {
      await app.files.rename('Tide.md', 'Harbor.md');
      const host = showModal(modal);
      host.querySelector<HTMLButtonElement>('button')!.click();
      await vi.waitFor(() => expect(host.textContent).toContain('Restored the note and its attachments'));
    }
    expect(await app.vault.read('Tide.md')).toBe(text + 'USER EDIT\n');
    expect(await app.vault.read('Other.md')).toBe(other + 'BACKLINK EDIT\n');
    expect(app.vault.exists('attachments/Tide/photo.png')).toBe(true);
    expect(app.vault.exists('Harbor.md')).toBe(false);
  });

  it.each(['undo', 'rollback'] as const)('preserves unsaved document edits during the move on %s', async (action) => {
    const text = '![photo][p]\n\n[p]: attachments/Tide/photo.png\n';
    const { app, docs, modal } = await setup({ 'Tide.md': text, 'attachments/Tide/photo.png': '' });
    const model = docs.acquire('Tide.md');
    await model.loaded;
    cleanup.push(() => docs.release(model));
    const rename = app.vault.rename.bind(app.vault);
    vi.spyOn(app.vault, 'rename').mockImplementation(async (from, to) => {
      const result = await rename(from, to);
      if (from === 'Tide.md') {
        model.replace(model.doc.length, model.doc.length, 'USER EDIT\n');
        if (action === 'rollback') throw new Error('Synthetic move failure');
      }
      return result;
    });
    if (action === 'rollback') await expect(app.files.rename('Tide.md', 'Harbor.md')).rejects.toThrow('Synthetic move failure');
    else {
      await app.files.rename('Tide.md', 'Harbor.md');
      model.replace(0, 0, 'LATER EDIT\n');
      const host = showModal(modal);
      host.querySelector<HTMLButtonElement>('button')!.click();
      await vi.waitFor(() => expect(host.textContent).toContain('Restored the note and its attachments'));
    }
    const expected = (action === 'undo' ? 'LATER EDIT\n' : '') + text + 'USER EDIT\n';
    expect(model.doc.toString()).toBe(expected);
    await model.flush();
    expect(await app.vault.read('Tide.md')).toBe(expected);
    expect(model.path).toBe('Tide.md');
    expect(app.vault.exists('attachments/Tide/photo.png')).toBe(true);
  });

  it('preserves edits saved between attachment rewrites when undoing their combined changes', async () => {
    const text = '![[attachments/Tide/a.png]]\n\n![[attachments/Tide/b.png]]\n';
    const { app, modal } = await setup({ 'Tide.md': text, 'attachments/Tide/a.png': '', 'attachments/Tide/b.png': '' });
    const rename = app.vault.rename.bind(app.vault);
    vi.spyOn(app.vault, 'rename').mockImplementation(async (from, to) => {
      if (from === 'attachments/Tide/b.png') await app.vault.modify('Tide.md', await app.vault.read('Tide.md') + 'USER EDIT\n');
      return rename(from, to);
    });
    await app.files.rename('Tide.md', 'Harbor.md');
    const host = showModal(modal);
    host.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('Restored the note and its attachments'));
    expect(await app.vault.read('Tide.md')).toBe(text + 'USER EDIT\n');
  });

  it('refuses undo when an edit overlaps a rewritten reference', async () => {
    const { app, docs, modal } = await setup({ 'Tide.md': '![[attachments/Tide/photo.png]]', 'attachments/Tide/photo.png': '' });
    const model = docs.acquire('Tide.md');
    await model.loaded;
    cleanup.push(() => docs.release(model));
    await app.files.rename('Tide.md', 'Harbor.md');
    const at = model.doc.toString().indexOf('Harbor');
    model.replace(at, at + 'Harbor'.length, 'USER EDIT');
    const host = showModal(modal);
    host.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('Restoration was skipped'));
    expect(model.doc.toString()).toContain('USER EDIT');
    expect(app.vault.exists('Harbor.md')).toBe(true);
    expect(app.vault.exists('attachments/Harbor/photo.png')).toBe(true);
  });

  it('waits for pending backlink writes before rolling back a failed rewrite', async () => {
    const text = '![[attachments/Tide/photo.png]]\n';
    const { app } = await setup({ 'Tide.md': text, 'Other.md': '[[Tide]]\n', 'Last.md': '[[Tide]]\n', 'attachments/Tide/photo.png': '' });
    const modify = app.vault.modify.bind(app.vault);
    let pending = false;
    vi.spyOn(app.vault, 'modify').mockImplementation(async (path, data) => {
      if (path === 'Other.md' && String(data).includes('Harbor')) throw new Error('Synthetic write failure');
      if (path === 'Last.md' && String(data).includes('Harbor')) {
        pending = true;
        await new Promise((resolve) => setTimeout(resolve, 20));
        const result = await modify(path, data + 'USER EDIT\n');
        pending = false;
        return result;
      }
      return modify(path, data);
    });
    await expect(app.files.rename('Tide.md', 'Harbor.md')).rejects.toThrow('Synthetic write failure');
    expect(pending).toBe(false);
    expect(await app.vault.read('Tide.md')).toBe(text);
    expect(await app.vault.read('Other.md')).toBe('[[Tide]]\n');
    expect(await app.vault.read('Last.md')).toBe('[[Tide]]\nUSER EDIT\n');
    expect(app.vault.exists('attachments/Tide/photo.png')).toBe(true);
  });

  it('rewrites only reference-definition destinations, including code examples and encoded paths', async () => {
    const text = [
      '![photo][p]', '', '[p]: attachments/Tide/photo.png "A photo"',
      '[attachments/Tide/photo.png]: attachments/Tide/photo.png "attachments/Tide/photo.png"',
      '[angle]: <attachments/Tide/my photo.png#detail> \'A title\'',
      '[encoded]: attachments/Tide/my%20photo.png?size=2',
      '```markdown', '[code]: attachments/Tide/photo.png', '```',
      '    [example]: attachments/Tide/photo.png',
    ].join('\n');
    const { app, modal } = await setup({ 'Tide.md': text, 'attachments/Tide/photo.png': '', 'attachments/Tide/my photo.png': '' });
    await app.files.rename('Tide.md', 'Harbor.md');
    const after = await app.vault.read('Harbor.md');
    expect(after).toBe(text.replace(/(: <?)attachments\/Tide\//g, '$1attachments/Harbor/'));
    expect(app.metadata.resolve('attachments/Harbor/photo.png', 'Harbor.md')).toBe('attachments/Harbor/photo.png');
    const host = showModal(modal);
    host.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('Restored the note and its attachments'));
    expect(await app.vault.read('Tide.md')).toBe(text);
  });

  it('keeps a canvas group background in place when its note moves', async () => {
    const { app } = await setup({
      'Tide.md': '![[attachments/Tide/background.png]] ![[attachments/Tide/own.png]]',
      'Board.canvas': JSON.stringify({ nodes: [{ type: 'group', background: 'attachments/Tide/background.png' }] }),
      'attachments/Tide/background.png': '', 'attachments/Tide/own.png': '',
    });
    expect(await planAttachmentMove(app, 'Tide.md', 'Harbor.md')).toEqual({
      moves: [{ from: 'attachments/Tide/own.png', to: 'attachments/Harbor/own.png' }],
      skipped: ['attachments/Tide/background.png'],
    });
    await app.files.rename('Tide.md', 'Harbor.md');
    expect(app.vault.exists('attachments/Tide/background.png')).toBe(true);
    expect(await app.vault.read('Harbor.md')).toContain('![[attachments/Tide/background.png]]');
  });

  it('moves owned attachments and updates ordinary, frontmatter and code references', async () => {
    const { app } = await setup({
      'Notes/Tide.md': '---\ncover: attachments/Tide/cover.png\nstatus: Ready\n---\n![[attachments/Tide/photo.png]]\n`![[attachments/Tide/code.png]]`',
      'Ready.md': '',
      'attachments/Tide/cover.png': '', 'attachments/Tide/photo.png': '', 'attachments/Tide/code.png': '',
    });
    expect(await app.files.rename('Notes/Tide.md', 'Notes/Harbor.md')).toBe(1);
    for (const name of ['cover', 'photo', 'code']) expect(app.vault.exists(`attachments/Harbor/${name}.png`)).toBe(true);
    const text = await app.vault.read('Notes/Harbor.md');
    expect(text).toContain('cover: attachments/Harbor/cover.png');
    expect(text).toContain('status: Ready');
    expect(text).toContain('![[attachments/Harbor/photo.png]]');
    expect(text).toContain('`![[attachments/Harbor/code.png]]`');
  });

  it('leaves shared files in place, including references from canvas and CSS', async () => {
    const { app } = await setup({
      'Tide.md': '![[attachments/Tide/shared.png]] ![[attachments/Tide/canvas.png]] ![[attachments/Tide/css.png]] ![[attachments/Tide/own.png]]',
      'Other.md': '---\ncover: attachments/Tide/shared.png\n---',
      'Board.canvas': '{"nodes":[{"type":"file","file":"attachments/Tide/canvas.png"}]}',
      '.tessera/snippets/cover.css': '.cover { background: url(../../attachments/Tide/css.png) }',
      'attachments/Tide/shared.png': '', 'attachments/Tide/canvas.png': '', 'attachments/Tide/css.png': '', 'attachments/Tide/own.png': '',
    });
    const plan = await planAttachmentMove(app, 'Tide.md', 'Harbor.md');
    expect(plan.moves).toEqual([{ from: 'attachments/Tide/own.png', to: 'attachments/Harbor/own.png' }]);
    expect(plan.skipped).toHaveLength(3);
    await app.files.rename('Tide.md', 'Harbor.md');
    expect(app.vault.exists('attachments/Tide/shared.png')).toBe(true);
    expect(app.vault.exists('attachments/Harbor/own.png')).toBe(true);
  });

  it('preflights destination collisions without changing the note', async () => {
    const { app } = await setup({ 'Tide.md': '![[attachments/Tide/photo.png]]', 'attachments/Tide/photo.png': '', 'attachments/Harbor/photo.png': '' });
    await expect(app.files.rename('Tide.md', 'Harbor.md')).rejects.toThrow('already exists');
    expect(app.vault.exists('Tide.md')).toBe(true);
    expect(app.vault.exists('attachments/Tide/photo.png')).toBe(true);
  });

  it('keeps the existing attachment folder when only the note capitalization changes', async () => {
    const { app } = await setup({ 'Tide.md': '![[attachments/Tide/photo.png]]', 'attachments/Tide/photo.png': '' });
    await app.files.rename('Tide.md', 'tide.md');
    expect(app.vault.exists('tide.md')).toBe(true);
    expect(app.vault.exists('attachments/Tide/photo.png')).toBe(true);
    expect(app.metadata.resolve('attachments/tide/photo.png', 'tide.md')).toBe('attachments/Tide/photo.png');
  });

  it('restores the whole move with one undo action', async () => {
    const text = '![[attachments/Tide/photo.png]]';
    const { app, modal } = await setup({ 'Tide.md': text, 'attachments/Tide/photo.png': 'image' });
    await app.files.rename('Tide.md', 'Harbor.md');
    const host = document.createElement('div'); document.body.append(host);
    const dispose = render(() => modal().content(() => {}), host);
    cleanup.push(() => { dispose(); host.remove(); });
    host.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(host.textContent).toContain('Restored the note and its attachments'));
    expect(await app.vault.read('Tide.md')).toBe(text);
    expect(app.vault.exists('attachments/Tide/photo.png')).toBe(true);
    expect(app.vault.exists('Harbor.md')).toBe(false);
  });

  it('asks for a preview before moving more than five files and cancels on close', async () => {
    const initial: Record<string, string> = { 'Tide.md': '' };
    for (let i = 0; i < 6; i++) { initial[`attachments/Tide/${i}.png`] = ''; initial['Tide.md'] += `![[attachments/Tide/${i}.png]]\n`; }
    const { app, modal } = await setup(initial);
    const moving = app.files.rename('Tide.md', 'Harbor.md');
    await vi.waitFor(() => expect(modal()?.title).toBe('Move note attachments'));
    expect(app.vault.exists('Tide.md')).toBe(true);
    const host = document.createElement('div'); document.body.append(host);
    const dispose = render(() => modal().content(() => {}), host);
    dispose(); host.remove();
    expect(await moving).toBe(0);
    expect(app.vault.exists('Tide.md')).toBe(true);
  });

  it('does not move attachments when the option is off', async () => {
    const { app } = await setup({ 'Tide.md': '![[attachments/Tide/photo.png]]', 'attachments/Tide/photo.png': '' });
    app.settings.set('files', 'attachmentsFollowNote', false);
    await app.files.rename('Tide.md', 'Harbor.md');
    expect(app.vault.exists('attachments/Tide/photo.png')).toBe(true);
  });
});
