// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { createComponent, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import type { Leaf } from '@/ui/api';
import type { GitStoreImpl } from '@/features/git/store';
import type { OpenDiffSpec } from '@/features/git/api';
import { DiffView } from '@/features/git/diff/DiffView';

const patch = 'diff --git a/vault/Note.md b/vault/Note.md\n--- a/vault/Note.md\n+++ b/vault/Note.md\n@@ -3 +3 @@\n-old\n+new\n';
let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  delete document.documentElement.dataset.layoutDiffHunks;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
function setup(kind: OpenDiffSpec['request']['kind'] = 'staged') {
  vi.stubGlobal('requestAnimationFrame', () => 1);
  document.documentElement.dataset.layoutDiffHunks = 'cards';
  const [spec, setSpec] = createSignal<OpenDiffSpec>({ title: 'Synthetic', request: { kind } });
  const read = vi.fn(async () => '# Working\n\nnew');
  const showFile = vi.fn(async (_id: string, ref: string, _path: string): Promise<string | null> => `# ${ref || 'Index'}\n\nnew`);
  const store = {
    native: { diff: vi.fn(async () => ({ patch, truncated: false })), showFile }, vaultId: 'test-vault',
    toVaultPath: (p: string) => p.replace(/^vault\//, ''), status: () => null,
  };
  const host = document.body.appendChild(document.createElement('div'));
  dispose = render(() => createComponent(DiffView, {
    app: { vault: { get: () => ({}), read }, workspace: { activeLeaf: () => null }, commands: { keyLabel: () => undefined } } as unknown as App,
    store: store as unknown as GitStoreImpl,
    leaf: { viewState: () => ({ state: { spec: spec() } }) } as unknown as Leaf,
  }), host);
  return { read, showFile, setSpec, title: () => host.querySelector('.gd-hunk-title')?.textContent };
}
it('reads staged headings from the index using repository paths', async () => {
  const f = setup();
  await vi.waitFor(() => expect(f.title()).toBe('Index'));
  expect(f.showFile).toHaveBeenCalledWith('test-vault', '', 'vault/Note.md');
  expect(f.read).not.toHaveBeenCalled();
});
it.each(['head', 'worktree'] as const)('reads %s headings from the working copy', async (kind) => {
  const f = setup(kind);
  await vi.waitFor(() => expect(f.title()).toBe('Working'));
  expect(f.read).toHaveBeenCalledWith('Note.md');
  expect(f.showFile).not.toHaveBeenCalled();
});
it('drops cached headings when the tab switches to history', async () => {
  const f = setup('worktree');
  await vi.waitFor(() => expect(f.title()).toBe('Working'));
  f.setSpec({ title: 'History', request: { kind: 'commit', ref: 'abc123' } });
  expect(f.title()).not.toBe('Working');
  await vi.waitFor(() => expect(f.title()).toBe('abc123'));
  expect(f.showFile).toHaveBeenCalledWith('test-vault', 'abc123', 'vault/Note.md');
});
it('ignores pending reads from an older specification', async () => {
  const f = setup('worktree');
  let resolve!: (s: string) => void;
  f.read.mockImplementation(() => new Promise((done) => { resolve = done; }));
  await vi.waitFor(() => expect(f.read).toHaveBeenCalled());
  f.setSpec({ title: 'History', request: { kind: 'commit', ref: 'def456' } });
  await vi.waitFor(() => expect(f.title()).toBe('def456'));
  resolve('# Stale\n\nnew');
  await Promise.resolve();
  expect(f.title()).toBe('def456');
});
