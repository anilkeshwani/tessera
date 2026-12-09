import { describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { DEFAULT_SETTINGS } from '@/core/settings';
import { handleUriAction } from '@/features/workflow/uri/actions';

// The periodic index needs a whole app. Here it knows no note, or the one a test sets.
const indexed = vi.hoisted(() => ({ path: null as string | null }));
vi.mock('@/features/workflow/periodic/periodicIndex', () => ({ withIndex: () => indexed.path }));

function fakeApp(confirmAnswer: boolean, files: string[] = []) {
  const app = {
    vault: {
      name: 'v',
      get: (p: string) => (files.includes(p) ? { path: p, isFolder: false } : null),
      exists: (p: string) => files.includes(p),
      modify: vi.fn(async () => ({})),
    },
    files: {
      append: vi.fn(async () => {}),
      createNote: vi.fn(async (o: { name: string }) => ({ path: `${o.name}.md` })),
    },
    workspace: { openFile: vi.fn(async () => {}), revealPane: vi.fn() },
    metadata: { resolve: () => null },
    ui: { confirm: vi.fn(async () => confirmAnswer), notice: vi.fn() },
    settings: { store: structuredClone(DEFAULT_SETTINGS), data: <T,>(_k: string, d: T) => d },
  };
  return app;
}
const run = (app: ReturnType<typeof fakeApp>, ...args: Parameters<typeof handleUriAction> extends [unknown, ...infer R] ? R : never) =>
  handleUriAction(app as unknown as App, ...args);

const newAction = (extra: object = {}) => ({ action: 'new' as const, name: 'Idea', content: 'x', append: false, ...extra });

describe('URI write confirmation', () => {
  it('opens a note from a note link without confirmation', async () => {
    const app = fakeApp(false, ['A.md']);
    await run(app, { action: 'open', vault: 'v', file: 'A' }, 'note');
    expect(app.ui.confirm).not.toHaveBeenCalled();
    expect(app.workspace.openFile).toHaveBeenCalledWith('A.md', undefined);
  });

  it('asks before a note link creates a note and does nothing when declined', async () => {
    const app = fakeApp(false);
    await run(app, newAction(), 'note');
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Create "Idea.md"?' }));
    expect(app.files.createNote).not.toHaveBeenCalled();
  });

  it('ignores silent for note links and opens the created note', async () => {
    const app = fakeApp(true);
    await run(app, newAction({ silent: true }), 'note');
    expect(app.files.createNote).toHaveBeenCalled();
    expect(app.workspace.openFile).toHaveBeenCalledWith('Idea.md');
  });

  it('never overwrites without confirmation, from a note or the OS', async () => {
    for (const origin of ['note', 'os'] as const) {
      const app = fakeApp(false, ['Idea.md']);
      await run(app, newAction({ overwrite: true }), origin);
      expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Overwrite "Idea.md"?' }));
      expect(app.vault.modify).not.toHaveBeenCalled();
    }
  });

  it('asks before an OS link appends and appends when confirmed', async () => {
    const app = fakeApp(true, ['Idea.md']);
    await run(app, newAction({ append: true }), 'os');
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Append to "Idea.md"?' }));
    expect(app.files.append).toHaveBeenCalledWith('Idea.md', 'x');
  });

  it('asks before an OS link creates a note even with silent', async () => {
    const declined = fakeApp(false);
    await run(declined, newAction({ silent: true }), 'os');
    expect(declined.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Create "Idea.md"?' }));
    expect(declined.files.createNote).not.toHaveBeenCalled();
    const accepted = fakeApp(true);
    await run(accepted, newAction({ silent: true }), 'os');
    expect(accepted.files.createNote).toHaveBeenCalled();
    expect(accepted.workspace.openFile).not.toHaveBeenCalled();
  });

  it('asks before a daily link creates a missing daily note', async () => {
    const app = fakeApp(false);
    await run(app, { action: 'daily', vault: 'v' }, 'os');
    expect(app.ui.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/^Create "/) }));
    expect(app.workspace.openFile).not.toHaveBeenCalled();
  });

  it('refuses a note link for another vault', async () => {
    const app = fakeApp(true, ['A.md']);
    await run(app, newAction({ vault: 'other' }), 'note');
    await run(app, { action: 'open', vault: 'other', file: 'A' }, 'note');
    expect(app.ui.confirm).not.toHaveBeenCalled();
    expect(app.files.createNote).not.toHaveBeenCalled();
    expect(app.workspace.openFile).not.toHaveBeenCalled();
    expect(app.ui.notice).toHaveBeenCalledTimes(2);
  });
});
