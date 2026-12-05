// @vitest-environment happy-dom
import { createComponent, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { applyLayout, defaultLayout } from '@/core/skin/layout';
import type { GitStore } from '@/features/git/api';
import CommitStrip, { commitLevel, dominantCommitFolder } from '@/features/skin/panes/CommitStrip';
import type { GitCommitFiles, GitStatus, NativeGit } from '@/platform/gitNative';
import { hideTooltip, showTooltip } from '@/ui/primitives/Tooltip';

vi.mock('@/ui/primitives/Tooltip', () => ({ hideTooltip: vi.fn(), showTooltip: vi.fn() }));

const sameVault = (path: string) => path;
const nestedVault = (path: string) => path.startsWith('notes/') ? path.slice('notes/'.length) : null;

describe('dominant commit folder', () => {
  it('counts nested paths under their top-level folder', () => {
    expect(dominantCommitFolder(['Methods/a.md', 'Pools/a.md', 'Pools/deep/b.md'], sameVault)).toBe('Pools');
  });

  it('breaks a final tie by the first path, even if another folder leads earlier', () => {
    expect(dominantCommitFolder(['Pools/a.md', 'Methods/a.md', 'Methods/b.md', 'Pools/b.md'], sameVault)).toBe('Pools');
    expect(dominantCommitFolder(['Methods/a.md', 'Pools/a.md'], sameVault)).toBe('Methods');
  });

  it('ignores root files when a folder is touched', () => {
    expect(dominantCommitFolder(['index.md', 'README.md', 'Pools/a.md'], sameVault)).toBe('Pools');
  });

  it('keeps empty commits and root-only commits neutral', () => {
    expect(dominantCommitFolder([], sameVault)).toBe('');
    expect(dominantCommitFolder(['index.md', 'README.md'], sameVault)).toBe('');
  });

  it('counts folders relative to a vault nested in a repository', () => {
    expect(dominantCommitFolder(['notes/Pools/a.md', 'notes/Pools/deep/b.md', 'notes/Methods/a.md'], nestedVault)).toBe('Pools');
  });

  it('ignores outside files even when they outnumber vault files', () => {
    expect(dominantCommitFolder(['src/a.ts', 'src/b.ts', 'notes-old/c.md', 'notes/Methods/a.md'], nestedVault)).toBe('Methods');
  });

  it('keeps commits touching only outside files or vault root files neutral', () => {
    expect(dominantCommitFolder(['src/a.ts', 'notes-old/b.md'], nestedVault)).toBe('');
    expect(dominantCommitFolder(['src/a.ts', 'notes/index.md'], nestedVault)).toBe('');
  });

  it('handles folder names that overlap object properties', () => {
    expect(dominantCommitFolder(['__proto__/a.md', 'constructor/a.md', '__proto__/b.md'], sameVault)).toBe('__proto__');
  });
});

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  applyLayout(defaultLayout());
  vi.clearAllMocks();
});

const commit = (hash: string, paths = ['notes/Pools/a.md']): GitCommitFiles => ({
  hash, subject: `Update ${hash}`, authorDate: Math.floor(Date.now() / 1000) - 120, paths,
});

function mountStrip(logFiles = vi.fn<NativeGit['logFiles']>().mockResolvedValue([]), folderColor: 'on' | 'off' = 'on') {
  applyLayout({ ...defaultLayout(), folderColor });
  const [status, setStatus] = createSignal({ head: 'head-a' } as GitStatus, { equals: false });
  const store = {
    native: { logFiles }, vaultId: 'synthetic-vault', status,
    repo: () => ({ gitAvailable: true, gitVersion: 'test', root: '/synthetic/repo', prefix: 'notes/' }),
    toVaultPath: nestedVault,
  } as unknown as GitStore;
  const openView = vi.fn();
  const app = {
    settings: { data: () => ({ Pools: 2 }), onChange: () => () => {} },
    vault: { childrenOf: () => [{ path: 'Pools', isFolder: true }], on: () => () => {} },
    workspace: { openView },
  } as unknown as App;
  const host = document.createElement('div');
  document.body.append(host);
  const dispose = render(() => createComponent(CommitStrip, { app, store }), host);
  disposers.push(dispose);
  return { host, openView, dispose, setHead: (head: string | null) => setStatus({ head } as GitStatus) };
}

describe('commit level', () => {
  it('buckets the changed path count into four size steps', () => {
    expect([0, 1, 2, 3, 4, 8, 9, 40].map(commitLevel)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
  });
});

describe('commit strip', () => {
  it.each(['on', 'off'] as const)('aligns date captions with newest-first tiles with folder colors %s', async (folderColor) => {
    const newest = commit('newest');
    const oldest = { ...commit('oldest'), authorDate: newest.authorDate - 3 * 86400 };
    const { host } = mountStrip(vi.fn().mockResolvedValue([newest, oldest]), folderColor);
    await vi.waitFor(() => expect(host.querySelectorAll('button')).toHaveLength(2));
    expect([...host.querySelectorAll('.cs-dates span')].map((el) => el.textContent)).toEqual(['2 min ago', '3 d ago']);
    expect(host.querySelector('button')?.getAttribute('aria-label')).toContain('Update newest');
    expect(host.querySelectorAll('button')[1].getAttribute('aria-label')).toContain('Update oldest');
  });

  it('shades tiles by files changed without folder colors outside Mosaic', async () => {
    const sizes = [1, 3, 8, 9];
    const rows = sizes.map((size, index) => commit(`hash-${index}`, Array.from({ length: size }, (_, file) => `notes/Pools/${file}.md`)));
    const { host } = mountStrip(vi.fn().mockResolvedValue(rows), 'off');
    await vi.waitFor(() => expect(host.querySelectorAll('button')).toHaveLength(4));
    const tiles = [...host.querySelectorAll('button')];
    expect(tiles.map((tile) => tile.dataset.level)).toEqual(['1', '2', '3', '4']);
    expect(tiles.some((tile) => tile.hasAttribute('data-glaze'))).toBe(false);
    expect(tiles[1].getAttribute('aria-label')).toBe('Update hash-1 · 3 files · 2 min ago');
    expect(host.querySelector('.cs-note')?.textContent).toBe('by files changed');
  });

  it('keeps folder colors and levels together in Mosaic', async () => {
    const { host } = mountStrip(vi.fn().mockResolvedValue([commit('one')]));
    await vi.waitFor(() => expect(host.querySelectorAll('button')).toHaveLength(1));
    const tile = host.querySelector('button')!;
    expect(tile.dataset.glaze).toBe('2');
    expect(tile.dataset.level).toBe('1');
    expect(host.querySelector('.cs-note')?.textContent).toBe('by folder touched');
  });

  it('renders at most 30 commits in log order with pinned folder colors and neutral outside commits', async () => {
    const rows = Array.from({ length: 35 }, (_, index) => commit(`hash-${index}`, index === 1 ? ['src/a.ts'] : undefined));
    const logFiles = vi.fn().mockResolvedValue(rows);
    const { host } = mountStrip(logFiles);
    await vi.waitFor(() => expect(host.querySelectorAll('button')).toHaveLength(30));
    expect(logFiles).toHaveBeenCalledWith('synthetic-vault', { limit: 30 });
    const tiles = host.querySelectorAll('button');
    expect(tiles[0].getAttribute('aria-label')).toBe('Update hash-0 · 1 file · 2 min ago');
    expect(tiles[0].dataset.glaze).toBe('2');
    expect(tiles[1].hasAttribute('data-glaze')).toBe(false);
    expect(tiles[29].getAttribute('aria-label')).toContain('Update hash-29');
    expect(host.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  });

  it('moves keyboard focus between tiles and opens the selected commit', async () => {
    const { host, openView } = mountStrip(vi.fn().mockResolvedValue([commit('first'), commit('second')]));
    await vi.waitFor(() => expect(host.querySelectorAll('button')).toHaveLength(2));
    const tiles = host.querySelectorAll('button');
    tiles[0].focus();
    tiles[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(tiles[1]);
    expect(tiles[1].tabIndex).toBe(0);
    expect(tiles[0].tabIndex).toBe(-1);
    const diff = document.createElement('button');
    document.body.append(diff);
    openView.mockImplementation(() => diff.focus());
    tiles[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(document.activeElement).toBe(diff);
    expect(openView).toHaveBeenCalledWith('git-diff', {
      state: { spec: { request: { kind: 'commit', ref: 'second' }, title: 'second: Update second' } }, target: undefined,
    });
    tiles[0].click();
    expect(openView).toHaveBeenLastCalledWith('git-diff', {
      state: { spec: { request: { kind: 'commit', ref: 'first' }, title: 'first: Update first' } }, target: undefined,
    });
    tiles[0].dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
    expect(showTooltip).toHaveBeenLastCalledWith(tiles[0], 'Update first · 1 file · 2 min ago', expect.any(PointerEvent));
    tiles[0].dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
    expect(hideTooltip).toHaveBeenCalled();
  });

  it('refreshes for HEAD changes and ignores stale log responses', async () => {
    let finishFirst!: (rows: GitCommitFiles[]) => void;
    const first = new Promise<GitCommitFiles[]>((resolve) => { finishFirst = resolve; });
    const logFiles = vi.fn().mockReturnValueOnce(first).mockResolvedValueOnce([commit('new-head')]);
    const { host, setHead } = mountStrip(logFiles);
    expect(logFiles).toHaveBeenCalledTimes(1);
    setHead('head-a');
    expect(logFiles).toHaveBeenCalledTimes(1);
    setHead('head-b');
    await vi.waitFor(() => expect(host.querySelector('button')?.getAttribute('aria-label')).toContain('new-head'));
    finishFirst([commit('old-head')]);
    await Promise.resolve();
    expect(host.querySelector('button')?.getAttribute('aria-label')).toContain('new-head');
    expect(logFiles).toHaveBeenCalledTimes(2);
    setHead(null);
    expect(host.querySelector('[role="toolbar"]')).toBeNull();
  });

  it('leaves no strip after a failed read or an unmount during a read', async () => {
    const failed = mountStrip(vi.fn().mockRejectedValue(new Error('Git unavailable')));
    await Promise.resolve();
    expect(failed.host.querySelector('[role="toolbar"]')).toBeNull();
    let finish!: (rows: GitCommitFiles[]) => void;
    const pending = new Promise<GitCommitFiles[]>((resolve) => { finish = resolve; });
    const { host, dispose } = mountStrip(vi.fn().mockReturnValue(pending));
    dispose();
    finish([commit('late')]);
    await Promise.resolve();
    expect(host.childElementCount).toBe(0);
  });
});
