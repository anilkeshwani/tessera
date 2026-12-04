// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { planAttachmentMove } from '@/features/attachments/follow';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });

async function setup(initial: Record<string, string>) {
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
  cleanup.push(() => { metadata.dispose(); vault.dispose(); return settings.flush(); });
  return { app, modal: () => modal! };
}

describe('attachments follow a note', () => {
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
