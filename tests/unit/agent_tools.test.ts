// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { createFileManager } from '@/core/fileManager';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { createSearchEngine } from '@/core/search';
import type { SearchEngine } from '@/core/search/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { createVaultTools } from '@/features/agent/tools';
import type { ToolContext } from '@/features/agent/types';

const FILES: Record<string, string> = {
  'Alpha.md':
    '---\ntags: [project/live]\nstatus: Draft\nowners: [Ann, Bo]\n---\n# Alpha\nThe zebra plan.\nSee [[Beta]] and [[Missing]] and [[Private/Secret]].\n\n## Details\nMore zebra detail. ^d1\n\n### Deeper\ninside\n\n## Next\nlater',
  'Beta.md': '# Beta\nLink back to [[Alpha]] and again [[Alpha|a]]. #idea',
  'Projects/Gamma.md': '---\nstatus: Done\n---\nzebra [[Alpha]]',
  'Private/Secret.md': '---\nstatus: Hidden\ntags: [secret-tag]\ncodename: x\n---\nzebra [[Alpha]]',
  'Projects/pic.png': 'binary',
};

const open: { metadata: MetadataCache; engine: SearchEngine }[] = [];
afterEach(() => {
  for (const o of open.splice(0)) {
    o.metadata.dispose();
    (o.engine as unknown as { dispose(): void }).dispose();
  }
});

async function setup(files: Record<string, string> = FILES) {
  const fs = new MemoryFS('agent', files);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  const engine = createSearchEngine(vault, metadata, settings);
  open.push({ metadata, engine });
  await metadata.start();
  const ui = { confirm: vi.fn(async () => true), notice: vi.fn() } as unknown as App['ui'];
  const workspace = { leaves: vi.fn((): unknown[] => []), activeFile: vi.fn((): string | null => null), activeLeaf: () => null, activeEditor: vi.fn((): unknown => null) };
  const app = {
    fs,
    vault,
    settings,
    metadata,
    search: engine,
    ui,
    workspace,
    files: createFileManager({ vault, metadata, settings, ui }),
  } as unknown as App;
  const reads: { path: string; from?: number; to?: number }[] = [];
  const ctx: ToolContext = {
    isExcluded: (p) => p === 'Private' || p.startsWith('Private/'),
    recordRead: (path, range) => void reads.push({ path, ...range }),
  };
  const tools = createVaultTools();
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const run = (name: string, input: Record<string, unknown> = {}) => tool(name).run(app, input, ctx);
  const text = async (name: string, input: Record<string, unknown> = {}) => {
    const r = await run(name, input);
    expect(r.isError, r.text).toBeFalsy();
    return r.text;
  };
  const error = async (name: string, input: Record<string, unknown> = {}) => {
    const r = await run(name, input);
    expect(r.isError, r.text).toBe(true);
    return r.text;
  };
  return { app, vault, metadata, workspace, reads, ctx, tools, tool, run, text, error };
}

const EXCLUDED = (p: string) => `"${p}" is excluded from the agent on this device.`;
const many = (n: number, make: (i: number) => [string, string]) => Object.fromEntries(Array.from({ length: n }, (_, i) => make(i)));

describe('agent vault tools', () => {
  it('names every tool once and marks only the three writers', async () => {
    const { tools } = await setup();
    expect(new Set(tools.map((t) => t.name)).size).toBe(14);
    expect(tools.filter((t) => t.kind === 'write').map((t) => t.name)).toEqual(['rename_note', 'create_note', 'update_frontmatter']);
  });

  it('refuses excluded paths, in any casing and by bare name', async () => {
    const { error } = await setup();
    for (const name of ['read_note', 'get_outline', 'get_backlinks', 'get_outgoing_links']) {
      expect(await error(name, { path: 'Private/Secret' })).toBe(EXCLUDED('Private/Secret'));
    }
    expect(await error('read_note', { path: 'private/secret.md' })).toBe(EXCLUDED('private/secret.md'));
    expect(await error('read_note', { path: 'Secret' })).toBe(EXCLUDED('Secret'));
    expect(await error('read_note', { path: 'Public/../Private/Secret' })).toBe(EXCLUDED('Private/Secret'));
    expect(await error('resolve_link', { link: '[[Secret]]' })).toBe(EXCLUDED('[[Secret]]'));
    expect(await error('list_folder', { path: 'Private' })).toBe(EXCLUDED('Private'));
    expect(await error('create_note', { path: 'private/new', content: '' })).toBe(EXCLUDED('private/new.md'));
    expect(await error('update_frontmatter', { path: 'Private/Secret', set: { a: 1 } })).toBe(EXCLUDED('Private/Secret'));
    expect(await error('rename_note', { from: 'Private/Secret', to: 'Out' })).toBe(EXCLUDED('Private/Secret'));
    expect(await error('rename_note', { from: 'Beta', to: 'Private/Beta' })).toBe(EXCLUDED('Private/Beta.md'));
  });

  it('filters excluded notes out of every list', async () => {
    const { text } = await setup();
    const outputs = [
      await text('search_notes', { query: 'zebra' }),
      await text('get_backlinks', { path: 'Alpha' }),
      await text('get_outgoing_links', { path: 'Alpha' }),
      await text('list_folder', { recursive: true }),
      await text('find_notes', { name: 'e' }),
      await text('list_tags'),
      await text('list_properties'),
      await text('list_properties', { name: 'status' }),
    ];
    for (const out of outputs) expect(out).not.toMatch(/Secret|secret-tag|codename|Hidden/);
  });

  it('rejects wrong input types without throwing', async () => {
    const { error, run, app, ctx, tool } = await setup();
    await error('search_notes', { query: 3 });
    await error('search_notes', { query: 'a', limit: 'ten' });
    await error('search_notes', { query: '/(/' });
    await error('read_note', {});
    await error('read_note', { path: 'Alpha', from_line: 0 });
    await error('read_note', { path: 'Alpha', heading: 'Details', block: 'd1' });
    await error('read_note', { path: 'Projects/pic.png' });
    await error('read_note', { path: 'Nope' });
    await error('list_folder', { recursive: 'yes' });
    await error('find_notes', {});
    await error('find_notes', { value: 'x', name: 'a' });
    await error('create_note', { path: 'x', content: 5 });
    await error('create_note', { path: '.obsidian/x', content: '' });
    await error('update_frontmatter', { path: 'Alpha', set: [1] });
    await error('update_frontmatter', { path: 'Alpha', remove: 'status' });
    await error('rename_note', { from: 'Alpha' });
    expect((await tool('list_tags').run(app, 'x' as never, ctx)).isError).toBe(true);
    expect((await run('get_active_note')).isError).toBeFalsy();
    expect(tool('rename_note').targets!({ from: 4 }, app)).toEqual([]);
  });

  it('searches with line numbers and records what was shown', async () => {
    const { text, reads } = await setup();
    const out = await text('search_notes', { query: 'zebra path:Projects' });
    expect(out).toBe('Projects/Gamma.md\n  L4: zebra [[Alpha]]');
    expect(reads).toEqual([{ path: 'Projects/Gamma.md', from: 4, to: 4 }]);
    expect(await text('search_notes', { query: 'nothinghere' })).toBe('No matches.');
  });

  it('runs concurrent searches one after another', async () => {
    const { text } = await setup();
    const [a, b] = await Promise.all([text('search_notes', { query: 'zebra' }), text('search_notes', { query: 'later' })]);
    expect(a).toContain('Alpha.md');
    expect(b).toContain('L17: later');
  });

  it('retries a search that the search pane superseded', async () => {
    const { app, text } = await setup();
    const pending = text('search_notes', { query: 'zebra' });
    await Promise.resolve();
    await Promise.resolve();
    void app.search.search('later');
    expect(await pending).toContain('Alpha.md');
  });

  it('caps search results and counts the rest', async () => {
    const { text, reads } = await setup(many(60, (i) => [`n${i}.md`, 'zebra']));
    const out = await text('search_notes', { query: 'zebra' });
    expect(out).toContain('10 more files not shown');
    expect(reads).toHaveLength(50);
  });

  it('reads a whole note, a section, a block and a line range', async () => {
    const { text, reads } = await setup();
    expect(await text('read_note', { path: 'Beta' })).toBe('Beta.md (lines 1-2 of 2)\n1\t# Beta\n2\tLink back to [[Alpha]] and again [[Alpha|a]]. #idea');
    expect(await text('read_note', { path: 'Alpha.md', heading: '## details' })).toBe(
      'Alpha.md (lines 10-15 of 17)\n10\t## Details\n11\tMore zebra detail. ^d1\n12\t\n13\t### Deeper\n14\tinside\n15\t',
    );
    expect(await text('read_note', { path: 'Alpha', block: '^d1' })).toContain('(lines 11-11 of 17)');
    expect(await text('read_note', { path: 'Alpha', from_line: 16, to_line: 99 })).toContain('(lines 16-17 of 17)');
    expect(reads).toEqual([
      { path: 'Beta.md', from: 1, to: 2 },
      { path: 'Alpha.md', from: 10, to: 15 },
      { path: 'Alpha.md', from: 11, to: 11 },
      { path: 'Alpha.md', from: 16, to: 17 },
    ]);
  });

  it('cuts a long note at a line boundary and says how to continue', async () => {
    const { text, reads } = await setup({ 'Long.md': `${'x'.repeat(999)}\n`.repeat(100), 'Wide.md': 'y'.repeat(70_000) });
    const out = await text('read_note', { path: 'Long' });
    const last = reads[0].to!;
    expect(out.length).toBeLessThan(60_500);
    expect(out).toContain(`(lines 1-${last} of 100)`);
    expect(out).toContain(`from_line ${last + 1} and to_line 100`);
    expect(await text('read_note', { path: 'Wide' })).toContain('line 1 is longer than');
  });

  it('outlines a note', async () => {
    const { text } = await setup();
    const out = await text('get_outline', { path: 'Alpha' });
    expect(out).toContain('Properties: tags, status, owners');
    expect(out).toContain('#project/live');
    expect(out).toContain('L10 ## Details');
  });

  it('lists backlinks, outgoing links and resolves a link', async () => {
    const { text } = await setup();
    expect(await text('get_backlinks', { path: 'Alpha' })).toBe('Beta.md L2: [[Alpha]]\nBeta.md L2: [[Alpha|a]]\nProjects/Gamma.md L4: [[Alpha]]');
    expect(await text('get_backlinks', { path: 'Alpha', limit: 1 })).toContain('2 more links');
    expect(await text('get_outgoing_links', { path: 'Alpha' })).toBe('Beta.md\nunresolved: Missing');
    expect(await text('resolve_link', { link: '![[Gamma#x|y]]', from: 'Alpha' })).toBe('Projects/Gamma.md');
    expect(await text('resolve_link', { link: '[g](Projects/Gamma.md#x)' })).toBe('Projects/Gamma.md');
    expect(await text('resolve_link', { link: 'Missing' })).toBe('unresolved');
  });

  it('lists folders first, with sizes and dates', async () => {
    const { text } = await setup();
    const lines = (await text('list_folder')).split('\n');
    expect(lines[0]).toBe('Projects/');
    expect(lines[1]).toMatch(/^Alpha\.md\t\d+ bytes\t\d{4}-\d{2}-\d{2}$/);
    expect(await text('list_folder', { path: 'projects' })).toContain('Projects/pic.png');
    const big = await setup(many(260, (i) => [`f/n${i}.md`, '']));
    expect(await big.text('list_folder', { path: 'f', limit: 1000 })).toContain('60 more entries not shown; narrow the request');
  });

  it('finds notes by tag, property, value and name', async () => {
    const { text } = await setup();
    expect(await text('find_notes', { tag: '#project' })).toBe('Alpha.md');
    expect(await text('find_notes', { property: 'Status' })).toBe('Alpha.md\nProjects/Gamma.md');
    expect(await text('find_notes', { property: 'status', value: 'done' })).toBe('Projects/Gamma.md');
    expect(await text('find_notes', { property: 'owners', value: 'bo' })).toBe('Alpha.md');
    expect(await text('find_notes', { name: 'gam', property: 'status' })).toBe('Projects/Gamma.md');
    expect(await text('find_notes', { tag: 'secret-tag' })).toBe('No notes match.');
  });

  it('counts tags and properties from visible notes', async () => {
    const { text } = await setup();
    expect(await text('list_tags')).toBe('#idea\t1\n#project\t1\n#project/live\t1');
    expect(await text('list_properties')).toMatch(/^status\t2\ttext\n/);
    expect(await text('list_properties', { name: 'owners' })).toBe('Ann\t1\nBo\t1');
  });

  it('reports the open note and selection', async () => {
    const { text, workspace, reads } = await setup();
    expect(await text('get_active_note')).toBe('No file is open.');
    workspace.activeFile.mockReturnValue('Private/Secret.md');
    expect(await text('get_active_note')).not.toContain('Secret');
    workspace.activeFile.mockReturnValue('Alpha.md');
    const cursor = { from: 6, head: 7 };
    workspace.activeEditor.mockReturnValue({
      path: 'Alpha.md',
      getCursor: (which?: 'from') => ({ line: cursor[which ?? 'head'], ch: 0 }),
      getSelection: () => 'The zebra plan.\nSee',
    });
    expect(await text('get_active_note')).toBe('Alpha.md\nCursor on line 8\nSelection (lines 7-8):\nThe zebra plan.\nSee');
    expect(reads).toEqual([{ path: 'Alpha.md', from: 7, to: 8 }]);
  });

  it('renames a note and rewrites links', async () => {
    const { text, error, vault, tool, app } = await setup();
    expect(tool('rename_note').targets!({ from: 'Beta', to: 'Projects/Beta two' }, app)).toEqual(['Beta.md', 'Projects/Beta two.md']);
    expect(await error('rename_note', { from: 'Beta', to: 'alpha' })).toContain('already exists');
    expect(await error('rename_note', { from: 'Nope', to: 'x' })).toContain('does not exist');
    expect(await error('rename_note', { from: 'Beta', to: 'Beta.png' })).toContain('extension');
    expect(await text('rename_note', { from: 'Beta', to: 'Delta' })).toBe('Renamed Beta.md to Delta.md. Links rewritten in 1 file.');
    expect(await vault.read('Alpha.md')).toContain('[[Delta]]');
    expect(await text('rename_note', { from: 'Delta', to: 'delta' })).toContain('to delta.md');
  });

  it('names the file it renames when a name exists with and without ".md"', async () => {
    const { text, vault, tool, app } = await setup({ todo: 'plain', 'todo.md': 'note' });
    expect(tool('rename_note').targets!({ from: 'todo', to: 'done' }, app)).toEqual(['todo', 'done']);
    expect(tool('rename_note').targets!({ from: 'todo.md', to: 'done' }, app)).toEqual(['todo.md', 'done.md']);
    expect(await text('rename_note', { from: 'todo', to: 'done' })).toContain('Renamed todo to done.');
    expect(await vault.read('todo.md')).toBe('note');
  });

  it('refuses a rename that would rewrite links in an excluded note', async () => {
    const { text, error, vault } = await setup();
    const before = await vault.read('Private/Secret.md');
    expect(await error('rename_note', { from: 'Alpha', to: 'Omega' })).toBe(
      'Renaming this note would change links in notes that are excluded from the agent. Rename it yourself in the file explorer.',
    );
    expect(vault.exists('Alpha.md')).toBe(true);
    expect(await vault.read('Private/Secret.md')).toBe(before);
    expect(await text('rename_note', { from: 'Beta', to: 'Omega' })).toContain('Links rewritten in 1 file.');
  });

  describe('with attachments that follow their note', () => {
    const files = { 'Tide.md': '![[attachments/Tide/a.png]]', 'Other.md': '[[Tide]]', 'attachments/Tide/a.png': 'x' };
    async function following(more: Record<string, string> = {}, excluded: string[] = []) {
      const s = await setup({ ...files, ...more });
      s.app.settings.set('files', 'attachmentLocation', 'note');
      s.app.settings.set('files', 'attachmentsFollowNote', true);
      s.app.settings.set('files', 'alwaysUpdateLinks', false);
      s.app.ui.modal = vi.fn(() => ({ close() {} })) as unknown as App['ui']['modal'];
      s.ctx.isExcluded = (p) => excluded.some((e) => p === e || p.startsWith(`${e}/`));
      return s;
    }

    it('says what moved', async () => {
      const { text, vault } = await following();
      expect(await text('rename_note', { from: 'Tide', to: 'Harbor' })).toMatch(/^Renamed Tide\.md to Harbor\.md\..* 1 attachment moved with it\.$/);
      expect(vault.exists('attachments/Harbor/a.png')).toBe(true);
    });

    it.each([
      ['out of', ['attachments/Tide'], 'would move attachments'],
      ['into', ['attachments/Harbor'], 'would move attachments'],
      ['past a link in', ['Other.md'], 'would change links'],
    ])('refuses to move them %s an excluded place', async (_, excluded, reason) => {
      const { error, vault } = await following({}, excluded);
      expect(await error('rename_note', { from: 'Tide', to: 'Harbor' })).toContain(reason);
      expect([vault.exists('Tide.md'), vault.exists('attachments/Tide/a.png')]).toEqual([true, true]);
    });

    describe('and an open note with unsaved edits', () => {
      const shared = { 'Tide.md': '![[attachments/Tide/a.png]] ![[attachments/Tide/Keep/s.png]]', 'Other.md': '![[attachments/Tide/Keep/s.png]]', 'attachments/Tide/Keep/s.png': 'x' };
      /** `Other.md` keeps the excluded attachment in place until the save number `on` drops its embed. */
      async function editing(on: number) {
        const s = await following(shared, ['attachments/Tide/Keep']);
        // The app's file manager sees the workspace, so its rename saves the open notes again.
        s.app.files = createFileManager(s.app);
        let saves = 0;
        const save = async () => {
          if (++saves === on) await s.vault.modify('Other.md', 'nothing');
        };
        s.workspace.leaves.mockReturnValue([{ editor: { save, cm: { state: { doc: null } } } }]);
        return s;
      }

      it('checks the plan that counts them', async () => {
        const { error, vault } = await editing(1);
        expect(await error('rename_note', { from: 'Tide', to: 'Harbor' })).toContain('would move attachments');
        expect([vault.exists('Tide.md'), vault.exists('attachments/Tide/Keep/s.png')]).toEqual([true, true]);
      });

      it('reports an excluded attachment that an edit after the check moved', async () => {
        const { error } = await editing(2);
        const said = await error('rename_note', { from: 'Tide', to: 'Harbor' });
        expect(said).toContain('links changed meanwhile');
        expect(said).not.toContain('Keep');
      });
    });

    it('does not name files it could not check, or claim a rename the user cancelled', async () => {
      const broken = await following({ 'Private/Bad.canvas': '{' }, ['Private']);
      expect(await broken.error('rename_note', { from: 'Tide', to: 'Harbor' })).toBe(
        'The attachments of this note could not be checked or moved. Rename it yourself in the file explorer.',
      );
      const { app, error } = await following();
      app.files.rename = async () => 0;
      expect(await error('rename_note', { from: 'Tide', to: 'Harbor' })).toBe('The user cancelled the rename.');
    });
  });

  it('creates a note without overwriting', async () => {
    const { text, error, vault, tool, app } = await setup();
    expect(tool('create_note').targets!({ path: 'New/Note v1.2' }, app)).toEqual(['New/Note v1.2.md']);
    expect(await text('create_note', { path: 'projects/sub/New', content: 'hi' })).toBe('Created Projects/sub/New.md.');
    expect(await vault.read('Projects/sub/New.md')).toBe('hi');
    expect(await error('create_note', { path: 'alpha', content: '' })).toContain('already exists');
  });

  it('sets and removes properties, leaving the body alone', async () => {
    const { text, error, vault, tool, app } = await setup({ 'A.md': '---\nstatus: Draft\nold: 1\n---\nbody\n', 'Bad.md': '---\na: [\n---\n' });
    expect(tool('update_frontmatter').targets!({ path: 'A' }, app)).toEqual(['A.md']);
    await text('update_frontmatter', { path: 'A', set: { status: 'Done' }, remove: ['old'] });
    expect(await vault.read('A.md')).toBe('---\nstatus: Done\n---\nbody\n');
    await error('update_frontmatter', { path: 'Bad', set: { b: 1 } });
    expect(await vault.read('Bad.md')).toBe('---\na: [\n---\n');
  });
});
