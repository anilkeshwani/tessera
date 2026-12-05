// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';
import { createEditHistory } from '@/features/bases/editHistory';

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setup(text: string) {
  const vault = new Vault(new MemoryFS('History fixture', { 'Sample.md': text }));
  await vault.load();
  const notice = vi.fn();
  const app = { vault, ui: { notice } } as unknown as App;
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  const history = createEditHistory(app);
  cleanups.push(() => { history.dispose(); docs.dispose(); vault.dispose(); });
  return { vault, docs, history, notice, write: (values: Record<string, unknown>) => history.write([{ path: 'Sample.md', values }]) };
}

describe('database edit history', () => {
  it.each([
    '---\r\nscore:  7 # comment\r\nstatus: "Open"\r\n---\r\nBody\r\n',
    '---\nscore: 7 # comment\n---\nBody\n',
    'Body without frontmatter\n',
    '---\nauthor:\n  name: "Ada" # comment\n---\nBody\n',
  ])('restores bytes across multiple edits, undo and redo: %s', async (text) => {
    const { vault, history, write } = await setup(text);
    await write({ score: 19, 'author.name': 'Grace' });
    const first = await vault.read('Sample.md');
    await write({ score: undefined });
    const second = await vault.read('Sample.md');
    await history.undo();
    expect(await vault.read('Sample.md')).toBe(first);
    await history.undo();
    expect(await vault.read('Sample.md')).toBe(text);
    await history.redo();
    expect(await vault.read('Sample.md')).toBe(first);
    await history.redo();
    expect(await vault.read('Sample.md')).toBe(second);
  });

  it('serializes rapid edits and drops redo after a fresh edit', async () => {
    const { vault, history, write } = await setup('---\nscore: 1\n---\n');
    await Promise.all([write({ score: 2 }), write({ score: 3 }), history.undo()]);
    expect(await vault.read('Sample.md')).toContain('score: 2');
    await write({ score: 4 });
    await history.redo();
    expect(await vault.read('Sample.md')).toContain('score: 4');
  });

  it('refuses conflicting edits and missing notes', async () => {
    const { vault, history, write, notice } = await setup('---\nscore: 1\n---\n');
    await write({ score: 2 });
    await vault.modify('Sample.md', '---\nscore: 9\n---\nLater edit\n');
    await history.undo();
    expect(await vault.read('Sample.md')).toContain('score: 9');
    expect(notice).toHaveBeenCalledOnce();
    await vault.rename('Sample.md', 'Moved.md');
    await history.undo();
    expect(vault.exists('Sample.md')).toBe(false);
  });

  it('keeps unsaved edits in an open document and restores its CRLF bytes', async () => {
    const text = '---\r\nscore:  1 # comment\r\n---\r\nBody\r\n';
    const { vault, docs, history, write } = await setup(text);
    const model = docs.acquire('Sample.md');
    cleanups.push(async () => { docs.release(model); await model.flush(); });
    await model.loaded;
    model.replace(model.doc.length, model.doc.length, 'Unsaved\n');
    await write({ score: 2 });
    expect(model.text()).toContain('Unsaved');
    await history.undo();
    await model.flush();
    expect(await vault.read('Sample.md')).toBe(text + 'Unsaved\r\n');
    await history.redo();
    expect(model.text()).toContain('score:  2 # comment');
  });

  it('records a multirow paste as one undo step', async () => {
    const { vault, history } = await setup('---\nscore: 1\n---\n');
    await vault.create('Second.md', '---\nscore: 4\n---\n');
    await history.write([{ path: 'Sample.md', values: { score: 2 } }, { path: 'Second.md', values: { score: 5 } }]);
    await history.undo();
    expect(await vault.read('Sample.md')).toContain('score: 1');
    expect(await vault.read('Second.md')).toContain('score: 4');
  });

  it('finishes a committed edit after the view closes without retaining history', async () => {
    const { vault, history, write } = await setup('---\nscore: 1\n---\n');
    const saved = write({ score: 2 });
    history.dispose();
    await saved;
    expect(await vault.read('Sample.md')).toContain('score: 2');
    await history.undo();
    expect(await vault.read('Sample.md')).toContain('score: 2');
    await write({ score: 3 });
    expect(await vault.read('Sample.md')).toContain('score: 2');
  });
});
