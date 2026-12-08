import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { DEFAULT_SETTINGS } from '@/core/settings';
import { handleUri, handleUriAction } from '@/features/workflow/uri/actions';
import { parseTesseraUri } from '@/features/workflow/uri/parseUri';

// The periodic index needs a whole app. Here it knows no note, or the one a test sets.
const indexed = vi.hoisted(() => ({ path: null as string | null }));
vi.mock('@/features/workflow/periodic/periodicIndex', () => ({ withIndex: () => indexed.path }));

function fakeApp(confirmAnswer: boolean, initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const app = {
    vault: {
      name: 'v',
      get: (p: string) => (files.has(p) ? { path: p, isFolder: false } : null),
      exists: (p: string) => files.has(p),
      read: async (p: string) => files.get(p) ?? '',
      create: vi.fn(async (p: string, text: string) => void files.set(p, text)),
      modify: vi.fn(async (p: string, text: string) => void files.set(p, text)),
      process: vi.fn(async (p: string, fn: (old: string) => string) => void files.set(p, fn(files.get(p) ?? ''))),
      createFolder: vi.fn(async () => {}),
    },
    files: {
      append: vi.fn(async (p: string, text: string) => {
        const old = files.get(p) ?? '';
        files.set(p, old && !old.endsWith('\n') ? `${old}\n${text}` : old + text);
      }),
      createNote: vi.fn(async (o: { name: string; folder?: string; content?: string }) => {
        const path = `${o.folder ? `${o.folder}/` : ''}${o.name}.md`;
        files.set(path, o.content ?? '');
        return { path };
      }),
    },
    workspace: { openFile: vi.fn(async () => {}), revealPane: vi.fn() },
    metadata: { resolve: () => null },
    ui: { confirm: vi.fn(async (_o: { title: string; message: string }) => confirmAnswer), notice: vi.fn() },
    settings: { store: structuredClone(DEFAULT_SETTINGS), data: <T,>(_k: string, d: T) => d },
  };
  return { app, files };
}
type Fake = ReturnType<typeof fakeApp>['app'];
const follow = (app: Fake, url: string, origin: 'note' | 'os', ctx: { clipboard?: string } = {}) =>
  handleUriAction(app as unknown as App, parseTesseraUri(url)!, origin, ctx);

// The shapes the Obsidian Web Clipper sends: the note text is on the clipboard and `content` is a fallback message.
const CLIP = 'obsidian://new?file=Clippings%2FAn%20article&vault=v&clipboard&content=Could%20not%20read%20the%20clipboard';
const NOTE = '---\ntitle: An article\n---\nBody of the clip.\n';

describe('link parameters for writing', () => {
  it('parses clipboard and prepend, on new and on daily', () => {
    expect(parseTesseraUri(CLIP)).toMatchObject({ action: 'new', name: 'An article', folder: 'Clippings', clipboard: true, content: 'Could not read the clipboard' });
    expect(parseTesseraUri('obsidian://new?file=A&prepend=true&content=x')).toMatchObject({ prepend: true, append: false });
    expect(parseTesseraUri('obsidian://daily?&prepend=true&vault=v&silent=true&clipboard&content=f')).toEqual({
      action: 'daily', vault: 'v', content: 'f', append: false, overwrite: false, silent: true, prepend: true, clipboard: true,
    });
    expect(parseTesseraUri('obsidian://daily?vault=v')).toEqual({ action: 'daily', vault: 'v' });
  });

  it('accepts a new link that carries only the clipboard flag', () => {
    expect(parseTesseraUri('obsidian://new?clipboard')).toMatchObject({ action: 'new', name: '', clipboard: true });
    expect(parseTesseraUri('obsidian://new?silent')).toBeNull();
  });
});

describe('links from another app that write', () => {
  it('creates the clipped note from the clipboard text and says so in the question', async () => {
    const { app, files } = fakeApp(true);
    await follow(app, CLIP, 'os', { clipboard: NOTE });
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Create "Clippings/An article.md"?',
      message: `A link asks to create the note "Clippings/An article.md" in the vault "v" with ${NOTE.length} characters from the clipboard.`,
      cancelFocused: true,
    }));
    expect(files.get('Clippings/An article.md')).toBe(NOTE);
    expect(app.workspace.openFile).toHaveBeenCalledWith('Clippings/An article.md');
  });

  it('writes nothing when the question is declined', async () => {
    const { app, files } = fakeApp(false, { 'A.md': 'old' });
    await follow(app, CLIP, 'os', { clipboard: NOTE });
    await follow(app, 'obsidian://new?file=A&overwrite&content=new', 'os');
    await follow(app, 'obsidian://new?file=A&prepend&content=new', 'os');
    await follow(app, 'obsidian://daily?content=x', 'os');
    expect(app.ui.confirm).toHaveBeenCalledTimes(4);
    expect([...files]).toEqual([['A.md', 'old']]);
    expect(app.workspace.openFile).not.toHaveBeenCalled();
  });

  it('falls back to content when the clipboard is empty', async () => {
    const { app, files } = fakeApp(true);
    await follow(app, CLIP, 'os', { clipboard: '' });
    expect(files.get('Clippings/An article.md')).toBe('Could not read the clipboard');
    expect(app.ui.confirm.mock.calls[0][0].message).not.toContain('clipboard');
  });

  it('never uses the clipboard for a link inside a note', async () => {
    const { app, files } = fakeApp(true);
    await follow(app, CLIP, 'note', { clipboard: 'secret from the clipboard' });
    expect(files.get('Clippings/An article.md')).toBe('Could not read the clipboard');
  });

  it('reports a link with neither a name nor text', async () => {
    const { app, files } = fakeApp(true);
    await follow(app, 'obsidian://new?clipboard', 'os', {});
    expect(app.ui.confirm).not.toHaveBeenCalled();
    expect(app.ui.notice).toHaveBeenCalledWith('The link has no note name and no text.', { kind: 'error' });
    expect(files.size).toBe(0);
  });

  it('prepends below the properties of an existing note', async () => {
    const { app, files } = fakeApp(true, { 'A.md': '---\ntags: [x]\n---\nold body\n', 'B.md': 'plain', 'C.md': '---\nonly: props\n---' });
    await follow(app, 'obsidian://new?file=A&prepend=true&content=clip', 'os');
    await follow(app, 'obsidian://new?file=B&prepend=true&content=clip', 'os');
    await follow(app, 'obsidian://new?file=C&prepend=true&content=clip', 'os');
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Prepend to "A.md"?' }));
    expect(files.get('A.md')).toBe('---\ntags: [x]\n---\nclip\nold body\n');
    expect(files.get('B.md')).toBe('clip\nplain');
    expect(files.get('C.md')).toBe('---\nonly: props\n---\nclip');
  });

  it('keeps CRLF line endings and a byte order mark when it prepends', async () => {
    const { app, files } = fakeApp(true, { 'A.md': '---\r\na: 1\r\n---\r\nbody\r\n', 'B.md': '\ufeffbody', 'E.md': '' });
    await follow(app, 'obsidian://new?file=A&prepend=true&content=x%0Ay', 'os');
    await follow(app, 'obsidian://new?file=B&prepend=true&content=x', 'os');
    await follow(app, 'obsidian://new?file=E&prepend=true&content=x', 'os');
    expect(files.get('A.md')).toBe('---\r\na: 1\r\n---\r\nx\r\ny\r\nbody\r\n');
    expect(files.get('B.md')).toBe('\ufeffx\nbody');
    expect(files.get('E.md')).toBe('x');
  });

  it('appends when a link sets several of append, prepend and overwrite', async () => {
    const { app, files } = fakeApp(true, { 'A.md': 'old' });
    await follow(app, 'obsidian://new?file=A&append&prepend&overwrite&content=x', 'os');
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Append to "A.md"?' }));
    await follow(app, 'obsidian://new?file=A&prepend&overwrite&content=y', 'os');
    expect(files.get('A.md')).toBe('y\nold\nx');
  });

  it('refuses a name that turns into a hidden file once it is cleaned', async () => {
    const { app, files } = fakeApp(true);
    await follow(app, 'obsidian://new?name=%3A.obsidian&content=x', 'os');
    expect(parseTesseraUri('obsidian://new?name=%20.git&content=x')).toBeNull();
    expect(app.ui.confirm).not.toHaveBeenCalled();
    expect(files.size).toBe(0);
  });

  it('follows one link at a time and leaves the focus on Cancel only for links from other apps', async () => {
    const { app, files } = fakeApp(true);
    let release!: (v: boolean) => void;
    app.ui.confirm.mockImplementationOnce(() => new Promise<boolean>((r) => (release = r)));
    const first = follow(app, 'obsidian://new?file=One&content=1', 'os');
    await vi.waitFor(() => expect(app.ui.confirm).toHaveBeenCalledTimes(1));
    await follow(app, 'obsidian://new?file=Two&content=2', 'os');
    expect(app.ui.confirm).toHaveBeenCalledTimes(1);
    expect(app.ui.notice).toHaveBeenCalledWith('Another link is waiting for your answer. This one was not followed.', { kind: 'error' });
    release(true);
    await first;
    expect([...files.keys()]).toEqual(['One.md']);
    await follow(app, 'obsidian://new?file=Three&content=3', 'os');
    await follow(app, 'obsidian://new?file=Four&content=4', 'note');
    expect(app.ui.confirm.mock.calls[1][0]).toMatchObject({ cancelFocused: true });
    expect(app.ui.confirm.mock.calls[2][0]).not.toHaveProperty('cancelFocused');
    expect(app.ui.confirm.mock.calls[2][0].message).toBe('A link asks to create the note "Four.md" with 1 character.');
  });

  it('creates the note when append or prepend names a note that does not exist', async () => {
    const { app, files } = fakeApp(true);
    await follow(app, 'obsidian://new?file=New&append=true&content=a', 'os');
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Create "New.md"?' }));
    expect(files.get('New.md')).toBe('a');
  });

  it('does not open the note for a silent link, and still asks', async () => {
    const { app, files } = fakeApp(true, { 'A.md': 'old' });
    await follow(app, 'obsidian://new?file=A&append=true&silent=true&content=more', 'os');
    expect(app.ui.confirm).toHaveBeenCalledTimes(1);
    expect(files.get('A.md')).toBe('old\nmore');
    expect(app.workspace.openFile).not.toHaveBeenCalled();
  });

  it('uses the vault the main process picked, so a link that names the id is not refused', async () => {
    const { app, files } = fakeApp(true);
    handleUri(app as unknown as App, 'tessera://new?vault=registry-id&name=A&content=x', 'os', { vault: 'v' });
    await vi.waitFor(() => expect(files.get('A.md')).toBe('x'));
    handleUri(app as unknown as App, 'tessera://new?vault=other&name=B&content=x', 'os');
    await vi.waitFor(() => expect(app.ui.notice).toHaveBeenCalled());
    expect(files.has('B.md')).toBe(false);
  });
});

describe('daily links that write', () => {
  const today = (files: Map<string, string>) => [...files.keys()].find((p) => /\d{4}-\d{2}-\d{2}\.md$/.test(p))!;

  it('creates today\'s note with the text when it is missing', async () => {
    const { app, files } = fakeApp(true);
    await follow(app, 'obsidian://daily?&append=true&vault=v&clipboard&content=f', 'os', { clipboard: 'clip' });
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Create ".*\.md"\?$/), message: expect.stringContaining('4 characters from the clipboard') }));
    expect(files.get(today(files))).toBe('clip');
    expect(app.workspace.openFile).toHaveBeenCalledWith(today(files));
  });

  it('adds to the note of today when it sits at an older path', async () => {
    const { app, files } = fakeApp(true, { 'Old place/today.md': 'first' });
    indexed.path = 'Old place/today.md';
    try {
      await follow(app, 'obsidian://daily?content=more', 'os');
    } finally {
      indexed.path = null;
    }
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Append to "Old place/today.md"?' }));
    expect([...files]).toEqual([['Old place/today.md', 'first\nmore']]);
  });

  it('appends by default, prepends and overwrites only when asked', async () => {
    const seed = fakeApp(true);
    await follow(seed.app, 'obsidian://daily?content=first', 'os');
    const path = today(seed.files);
    for (const [query, title, result] of [
      ['content=more', 'Append to', 'first\nmore'],
      ['append=true&content=more', 'Append to', 'first\nmore'],
      ['prepend=true&content=more', 'Prepend to', 'more\nfirst'],
      ['overwrite=true&content=more', 'Overwrite', 'more'],
      ['append=true&overwrite=true&content=more', 'Append to', 'first\nmore'],
    ]) {
      const { app, files } = fakeApp(true, { [path]: 'first' });
      await follow(app, `obsidian://daily?${query}`, 'os');
      expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: `${title} "${path}"?` }));
      expect(files.get(path)).toBe(result);
    }
  });
});
