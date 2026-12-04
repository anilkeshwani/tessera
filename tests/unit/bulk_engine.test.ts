// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { ChangeSet } from '@codemirror/state';
import { MemoryFS } from '@/core/fs/memory';
import { Vault } from '@/core/vault';
import type { App } from '@/core/app';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';
import { apply, scan, snippet, undo, type BulkJob } from '@/features/panes/shared/bulk/engine';
import { applyTagChange } from '@/features/panes/tags/tagRewrite';
import { updateFrontmatter } from '@/core/frontmatter';

async function setup(files: Record<string, string>) {
  const vault = new Vault(new MemoryFS('t', files));
  await vault.load();
  const app = { vault, ui: { notice: () => {} } } as unknown as App;
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  return { app, vault, docs };
}

function renameJob(paths: string[], from = 'work', to = 'job'): BulkJob {
  return {
    title: 't', action: 'a', done: 'd', undoLabel: 'u', unit: ['tag', 'tags'], paths,
    transform: (text) => applyTagChange(text, { kind: 'rename', from, to }),
  };
}

const progress = () => {};

describe('bulk engine', () => {
  it('previews only notes that change, with counts and snippets', async () => {
    const { app } = await setup({ 'a.md': '#work and #work/x\n', 'b.md': 'nothing\n', 'c.md': '---\ntags: [work]\n---\n' });
    const plan = (await scan(app, renameJob(['a.md', 'b.md', 'c.md', 'missing.md']), progress, { cancelled: false }))!;
    expect(plan.items.map((i) => [i.path, i.count])).toEqual([['a.md', 2], ['c.md', 1]]);
    expect(plan.total).toBe(3);
    expect(plan.items[0]).toMatchObject({ before: '#work and #work/x', after: '#job and #job/x' });
  });

  it('applies to closed notes through the vault and undoes as one operation', async () => {
    const { app, vault } = await setup({ 'a.md': '#work\n', 'b.md': '---\ntags:\n  - work   # c\n---\n' });
    const job = renameJob(['a.md', 'b.md']);
    const plan = (await scan(app, job, progress, { cancelled: false }))!;
    const { journal } = await apply(app, job, plan, progress, { cancelled: false });
    expect(journal).toHaveLength(2);
    expect(await vault.read('a.md')).toBe('#job\n');
    expect(await vault.read('b.md')).toBe('---\ntags:\n  - job   # c\n---\n');
    const r = await undo(app, journal);
    expect(r).toEqual({ restored: 2, skipped: [] });
    expect(await vault.read('a.md')).toBe('#work\n');
    expect(await vault.read('b.md')).toBe('---\ntags:\n  - work   # c\n---\n');
  });

  it('changes an open note with unsaved edits through its document, keeping the edits', async () => {
    const { app, vault, docs } = await setup({ 'open.md': '#work on disk\n' });
    const model = docs.acquire('open.md');
    await model.loaded;
    model.applyLocal(null, ChangeSet.of([{ from: model.doc.length, insert: 'unsaved #work\n' }], model.doc.length));
    expect(model.dirty).toBe(true);
    const job = renameJob(['open.md']);
    const plan = (await scan(app, job, progress, { cancelled: false }))!;
    expect(plan.items[0].count).toBe(2);
    const { journal } = await apply(app, job, plan, progress, { cancelled: false });
    expect(model.doc.toString()).toBe('#job on disk\nunsaved #job\n');
    await model.flush();
    expect(await vault.read('open.md')).toBe('#job on disk\nunsaved #job\n');
    await undo(app, journal);
    expect(model.doc.toString()).toBe('#work on disk\nunsaved #work\n');
  });

  it('stops between notes when cancelled and journals what was applied', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 30; i++) files[`n${String(i).padStart(2, '0')}.md`] = `#work ${i}\n`;
    const { app, vault } = await setup(files);
    const job = renameJob(Object.keys(files));
    const plan = (await scan(app, job, progress, { cancelled: false }))!;
    const cancel = { cancelled: false };
    const { journal } = await apply(app, job, plan, (p) => { if (p.done >= 8) cancel.cancelled = true; }, cancel);
    expect(journal.length).toBe(8);
    expect(await vault.read('n07.md')).toBe('#job 7\n');
    expect(await vault.read('n08.md')).toBe('#work 8\n');
    await undo(app, journal);
    expect(await vault.read('n07.md')).toBe('#work 7\n');
  });

  it('leaves notes edited after the apply alone on undo', async () => {
    const { app, vault } = await setup({ 'a.md': '#work\n', 'b.md': '#work\n' });
    const job = renameJob(['a.md', 'b.md']);
    const plan = (await scan(app, job, progress, { cancelled: false }))!;
    const { journal } = await apply(app, job, plan, progress, { cancelled: false });
    await vault.modify('b.md', '#job edited later\n');
    const r = await undo(app, journal);
    expect(r).toEqual({ restored: 1, skipped: ['b.md'] });
    expect(await vault.read('b.md')).toBe('#job edited later\n');
  });

  it('re-transforms a note that changed between preview and apply', async () => {
    const { app, vault } = await setup({ 'a.md': '#work\n' });
    const job = renameJob(['a.md']);
    const plan = (await scan(app, job, progress, { cancelled: false }))!;
    await vault.modify('a.md', 'new line\n#work\n');
    await apply(app, job, plan, progress, { cancelled: false });
    expect(await vault.read('a.md')).toBe('new line\n#job\n');
  });

  it('changes inline tags of a note with invalid frontmatter and never rewrites that block', async () => {
    const { app, vault } = await setup({ 'bad.md': '---\ntags: [work\n---\n#work\n' });
    const job = renameJob(['bad.md']);
    const plan = (await scan(app, job, progress, { cancelled: false }))!;
    await apply(app, job, plan, progress, { cancelled: false });
    expect(await vault.read('bad.md')).toBe('---\ntags: [work\n---\n#job\n');
  });

  it('skips notes whose transform throws, such as a property edit on invalid YAML', async () => {
    const { app } = await setup({ 'bad.md': '---\na: [1\n---\n', 'ok.md': '---\na: 1\n---\n' });
    const job: BulkJob = {
      ...renameJob(['bad.md', 'ok.md']),
      transform: (text) => ({ text: updateFrontmatter(text, (fm) => void (fm.a = 2)), count: 1 }),
    };
    const plan = (await scan(app, job, progress, { cancelled: false }))!;
    expect(plan.items.map((i) => i.path)).toEqual(['ok.md']);
    expect(plan.failed).toEqual(['bad.md']);
  });

  it('shows the first differing lines as the snippet', () => {
    expect(snippet('a\nb\nc', 'a\nB\nc')).toEqual({ before: 'b', after: 'B' });
    expect(snippet('a\nb\nc', 'a\nc')).toEqual({ before: 'b', after: '(removed)' });
  });
});
