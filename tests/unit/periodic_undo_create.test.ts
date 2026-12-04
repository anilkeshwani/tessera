// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';
import { undoCreate } from '@/features/workflow/periodic/periodNotes';

const disposers: (() => void)[] = [];
afterEach(() => { disposers.splice(0).forEach((f) => f()); vi.restoreAllMocks(); });

async function setup() {
  const fs = new MemoryFS('Undo fixture', { 'Daily.md': 'Template\n' });
  const vault = new Vault(fs);
  await vault.load();
  const notice = vi.fn();
  const app = { fs, vault, settings: { store: { files: { trash: 'permanent' } } }, ui: { notice } } as unknown as App;
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  disposers.push(() => { setOpenDocs(app, null); docs.dispose(); vault.dispose(); });
  const model = docs.acquire('Daily.md');
  await model.loaded;
  return { fs, vault, app, docs, model, notice };
}

describe('calendar creation undo', () => {
  it('keeps a recoverable copy even when the configured trash mode is permanent', async () => {
    const { app, fs, vault } = await setup();
    expect(await undoCreate(app, 'Daily.md', 'Template\n')).toBe(true);
    expect(vault.exists('Daily.md')).toBe(false);
    expect(await fs.readText('.trash/Daily.md')).toBe('Template\n');
  });

  it('keeps typing during the pending move and suppresses the watcher delete until checked', async () => {
    const { app, fs, vault, model, docs, notice } = await setup();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      if (from !== 'Daily.md') return;
      model.replace(0, 0, 'Typed during undo\n');
      vault.applyExternalChanges([{ type: 'delete', path: from }]);
      expect(model.disposed).toBe(false);
    });
    // The old implementation uses remove when permanent deletion is configured.
    const remove = fs.remove.bind(fs);
    vi.spyOn(fs, 'remove').mockImplementation(async (path) => {
      model.replace(0, 0, 'Typed during undo\n');
      await remove(path);
    });
    expect(await undoCreate(app, 'Daily.md', 'Template\n')).toBe(false);
    expect(await fs.readText('Daily.md')).toBe('Typed during undo\nTemplate\n');
    expect(docs.get('Daily.md')).toBe(model);
    expect(model.disposed).toBe(false);
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('was kept'));
  });

  it('restores an external write made after the comparison but before the move', async () => {
    const { app, fs, model } = await setup();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === 'Daily.md') await fs.writeText(from, 'External edit\n');
      await rename(from, to);
    });
    const remove = fs.remove.bind(fs);
    vi.spyOn(fs, 'remove').mockImplementation(async (path) => {
      await fs.writeText(path, 'External edit\n');
      await remove(path);
    });
    expect(await undoCreate(app, 'Daily.md', 'Template\n')).toBe(false);
    expect(await fs.readText('Daily.md')).toBe('External edit\n');
    expect(model.disposed).toBe(false);
  });

  it('preserves both versions when an external writer re-creates the path during the move', async () => {
    const { app, fs } = await setup();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      await rename(from, to);
      if (from === 'Daily.md') await fs.writeText(from, 'Replacement\n');
    });
    expect(await undoCreate(app, 'Daily.md', 'Template\n')).toBe(false);
    expect(await fs.readText('Daily.md')).toBe('Replacement\n');
    expect(await fs.readText('.trash/Daily.md')).toBe('Template\n');
  });

  it('keeps a buffer edited while the final disk comparison is pending', async () => {
    const { app, fs, model } = await setup();
    const read = fs.readText.bind(fs);
    vi.spyOn(fs, 'readText').mockImplementation(async (path) => {
      const text = await read(path);
      if (path === '.trash/Daily.md') model.replace(0, 0, 'Late edit\n');
      return text;
    });
    expect(await undoCreate(app, 'Daily.md', 'Template\n')).toBe(false);
    expect(await read('Daily.md')).toBe('Late edit\nTemplate\n');
  });

  it('keeps edits if the last pane closes while undo is pending', async () => {
    const { app, fs, model, docs } = await setup();
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (from === 'Daily.md') {
        model.replace(0, 0, 'Before closing\n');
        docs.release(model);
        await Promise.resolve();
      }
      await rename(from, to);
    });
    expect(await undoCreate(app, 'Daily.md', 'Template\n')).toBe(false);
    expect(await fs.readText('Daily.md')).toBe('Before closing\nTemplate\n');
  });

  it('restores the file if checking its trashed contents fails', async () => {
    const { app, fs, model } = await setup();
    const read = fs.readText.bind(fs);
    vi.spyOn(fs, 'readText').mockImplementation(async (path) => {
      if (path.startsWith('.trash/')) throw new Error('Synthetic read failure');
      return read(path);
    });
    await expect(undoCreate(app, 'Daily.md', 'Template\n')).rejects.toThrow('Synthetic read failure');
    expect(await read('Daily.md')).toBe('Template\n');
    expect(model.disposed).toBe(false);
  });
});
