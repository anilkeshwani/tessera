// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { parseFrontmatter } from '@/core/frontmatter';
import { createMetadataCache } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { getMarkdownIt } from '@/editor/render/markdown';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { createAgentHub } from '@/features/agent/hub';
import { createHistoryStore } from '@/features/agent/history/store';
import { findConversationNote, renderTranscriptNote, saveTranscriptNote } from '@/features/agent/history/transcriptNote';
import type { SessionSnapshot, TranscriptItem } from '@/features/agent/types';
import { vaultIdentity } from '@/features/customize/plugins/deviceStore';
import type { NativeAgent } from '@/platform/agentNative';

const open: MetadataCache[] = [];
afterEach(() => {
  for (const m of open.splice(0)) m.dispose();
});

async function setup() {
  const fs = new MemoryFS('transcripts', { 'Plan.md': '# Plan', 'Projects/Beta.md': '# Beta', 'Private/Secret.md': 'hidden', 'pic.png': 'x' });
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  open.push(metadata);
  await metadata.start();
  const app = { fs, vault, settings, metadata, ui: { notice: vi.fn(), confirm: vi.fn(async () => true) }, workspace: { activeFile: () => null, activeLeaf: () => null } } as unknown as App;
  return { app, vault, metadata };
}

const excluded = (p: string) => p === 'Private' || p.startsWith('Private/');
const user = (id: string, text: string): TranscriptItem => ({ kind: 'user', id, text, at: 1, checkpoint: null });
const answer = (id: string, text: string): TranscriptItem => ({ kind: 'assistant', id, text, streaming: false });
const tool = (id: string, name: string, input: Record<string, unknown>, status: 'done' | 'denied' = 'done'): TranscriptItem => ({ kind: 'tool', id, name, input, status, result: 'SECRET RESULT' });

function snapshot(patch: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    id: 'conv-1',
    cliSessionId: null,
    title: 'Harbor plan',
    createdAt: new Date(2026, 2, 5, 9, 7).getTime(),
    updatedAt: new Date(2026, 2, 5, 9, 8).getTime(),
    model: 'claude-test',
    items: [user('u1', 'First question'), answer('a1', 'First answer about [[Plan]].')],
    reads: [{ path: 'Plan.md' }],
    changed: [],
    ...patch,
  };
}

const PATH = 'Chats/2026-03-05 0907 Harbor plan.md';
const save = (app: App, s: SessionSnapshot, existing?: string) => saveTranscriptNote(app, s, 'Chats', existing, excluded);

describe('transcript note', () => {
  it('renders each item kind and leaves excluded paths out', async () => {
    const { app } = await setup();
    const text = renderTranscriptNote(
      snapshot({
        items: [
          user('u', '# not a heading\n#tag stays\n```sh\n# comment\n```'),
          answer('a', 'See [[Plan]]. ![x](https://evil.example/?q=1) <img src="https://evil.example">'),
          tool('1', 'Read', { file_path: 'Plan.md' }),
          tool('2', 'mcp__tessera__search_notes', { query: 'harbor' }),
          tool('3', 'Bash', { command: 'cat hunter2' }),
          tool('4', 'mcp__tessera__rename_note', { from: 'A.md', to: 'B.md' }),
          tool('6', 'Delete', { file_path: 'Old.md' }),
          tool('7', 'Patch', { changes: [{ path: 'Plan.md', kind: 'delete' }, { path: 'Private/Secret.md', kind: 'add', content: 'BODY' }] }),
          tool('5', 'Write', { file_path: 'Private/Secret.md', content: 'BODY' }, 'denied'),
          { kind: 'changes', id: 'c', from: 'x', to: 'y', files: ['Projects/Beta.md', 'Private/Secret.md'].map((path) => ({ path, status: 'modified' as const, binary: false, added: 1, removed: 0 })) },
          { kind: 'notice', id: 'n1', text: 'It\nbroke', level: 'error' },
          { kind: 'notice', id: 'n2', text: 'compacted', level: 'info' },
        ],
        reads: [{ path: 'pic.png' }, { path: 'Plan.md' }, { path: 'Private/Secret.md' }, { path: 'Gone.md' }],
        changed: ['Projects/Beta.md', 'Private/Secret.md'],
      }),
      app,
      excluded,
    );
    const fm = parseFrontmatter(text)!;
    expect(fm['agent-conversation']).toBe('conv-1');
    expect(fm.model).toBe('claude-test');
    expect(fm).not.toHaveProperty('provider');
    expect(parseFrontmatter(renderTranscriptNote(snapshot({ provider: 'codex-api' }), app, excluded))!.provider).toBe('codex-api');
    expect(fm['notes-read']).toEqual(['[[Plan]]', '[[pic.png]]']);
    expect(fm['notes-changed']).toEqual(['[[Beta]]']);
    expect(text).toContain('# Harbor plan\n\n## You\n\n\\# not a heading\n#tag stays\n```sh\n# comment\n```\n\n## Agent\n\n');
    expect(text).toContain('[x](https://evil.example/?q=1) &lt;img');
    expect(text).toContain('- Read Plan.md\n- Search: harbor\n- Ran a command\n- Renamed A.md to B.md\n- Deleted Old.md\n- Edited Plan.md, an excluded file\n- Wrote an excluded file (denied)\n\nChanged: [[Beta]]\n\n*It broke*\n');
    expect(text).not.toMatch(/SECRET|hunter2|BODY|Secret|compacted/);
  });

  it('loads no remote image through a reference or from the user text', async () => {
    const { app, vault } = await setup();
    const remote = () => vault.read(PATH).then((text) => {
      const tokens = getMarkdownIt({ breaks: false }).parse(text.slice(text.indexOf('# Harbor')), {});
      return tokens.flatMap((t) => t.children ?? []).filter((t) => t.type === 'image' || t.type === 'html_inline');
    });
    const items = [
      user('u1', '![chart][plot] ![direct](https://example.invalid/a) <img src="https://example.invalid/b"> costs $x$\n\n[own]: https://example.invalid/own'),
      answer('a1', '[plot]: https://example.invalid/path\n\nSum $y$'),
    ];
    await save(app, snapshot({ items }));
    expect(await remote()).toEqual([]);
    const text = await vault.read(PATH);
    expect(text).toContain('\\![chart][plot] \\![direct]');
    expect(text).toContain('costs $x$');
    expect(text).toContain('Sum \\$y\\$');

    // Below an edited note, the user's own image must not pick up a definition from a later answer.
    await vault.modify(PATH, `${text}\n![mine][later]\n`);
    await save(app, snapshot({ items: [...items, answer('a2', '[later]: https://example.invalid/later')] }), PATH);
    expect(await remote()).toEqual([]);
  });

  it('makes a safe file name and does not overwrite another file', async () => {
    const { app, vault } = await setup();
    const s = snapshot({ title: 'a/b: c*? "d" <e> | #f ^[g]\\  ' + 'h'.repeat(80) });
    const path = (await save(app, s))!;
    const name = path.slice('Chats/2026-03-05 0907 '.length, -3);
    expect(path.startsWith('Chats/2026-03-05 0907 ab c d e f g')).toBe(true);
    expect(name.length).toBeLessThanOrEqual(60);
    expect(await save(app, snapshot({ id: 'other', title: '///' }))).toBe('Chats/2026-03-05 0907 Conversation.md');
    expect(await save(app, snapshot({ id: 'third', title: '?' }))).toBe('Chats/2026-03-05 0907 Conversation 1.md');
    expect(vault.exists(path)).toBe(true);
  });

  it('overwrites an untouched note and appends below the edits of a changed one', async () => {
    const { app, vault } = await setup();
    expect(await save(app, snapshot())).toBe(PATH);
    const second = snapshot({ items: [...snapshot().items, user('u2', 'Second question')] });
    await save(app, second, PATH);
    expect(await vault.read(PATH)).toContain('Second question');

    await vault.modify(PATH, (await vault.read(PATH)).replace('First answer', 'My own words').replace('created:', 'mine: keep\ncreated:'));
    const third = snapshot({ items: [...second.items, answer('a2', 'Second answer')] });
    await save(app, third, PATH);
    let text = await vault.read(PATH);
    expect(text).toContain('My own words');
    expect(text).toContain('mine: keep');
    expect(text.match(/Second question/g)).toHaveLength(1);
    expect(text.indexOf('Second answer')).toBeGreaterThan(text.indexOf('Second question'));

    await save(app, snapshot({ items: [...third.items, user('u3', 'Third question')] }), PATH);
    text = await vault.read(PATH);
    expect(text).toContain('My own words');
    expect(text.match(/Second answer/g)).toHaveLength(1);
    expect(text).toContain('Third question');
  });

  it('finds a moved note by its id', async () => {
    const { app, vault, metadata } = await setup();
    await save(app, snapshot());
    await vault.createFolder('Archive');
    await vault.rename(PATH, 'Archive/Kept.md');
    await vi.waitFor(() => expect(metadata.getCache('Archive/Kept.md')?.frontmatter).toBeDefined());
    expect(await save(app, snapshot(), PATH)).toBe('Archive/Kept.md');
    expect(vault.exists(PATH)).toBe(false);
    expect(await findConversationNote(app, 'conv-1', undefined)).toBe('Archive/Kept.md');
  });

  it('writes nothing into an excluded folder', async () => {
    const { app, vault } = await setup();
    expect(await saveTranscriptNote(app, snapshot(), 'Private', undefined, excluded)).toBeNull();
    expect(vault.exists('Private/2026-03-05 0907 Harbor plan.md')).toBe(false);
  });
});

describe('agent controller history', () => {
  it('reopens a saved conversation and writes its note after a change', async () => {
    const { app, vault } = await setup();
    Object.assign(app.fs, { vault: { id: 'v' }, absolutePath: () => '/v' });
    await createHistoryStore(vaultIdentity(app)).save(snapshot());
    const native = { probe: async () => ({ found: false, git: false, sandbox: false }), onEvent: () => () => {}, stop: async () => {}, realPaths: async (_: string, paths: string[]) => paths } as unknown as NativeAgent;
    const hub = createAgentHub(app, native);
    const controller = hub.create();
    await controller.openConversation('conv-1');
    controller.session()!.noteRestored(['Plan.md']);
    const pending: Promise<unknown>[] = [];
    window.dispatchEvent(new CustomEvent('tessera:flush', { detail: pending }));
    await Promise.all(pending);
    const notes = () => vault.markdownFiles().filter((f) => f.path.startsWith('Agent conversations/'));
    expect(notes()).toHaveLength(1);
    expect(hub.conversations.entries()[0].notePath).toBe(notes()[0].path);
    await controller.deleteConversation();
    expect(controller.session()).toBeNull();
    expect(hub.conversations.entries()).toEqual([]);
    expect(notes()).toHaveLength(1);
    hub.dispose();
  });
});
