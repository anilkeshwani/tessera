// @vitest-environment happy-dom
import { createComponent, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createGitFlows } from '@/features/git/flows';
import { HistoryView } from '@/features/git/history/HistoryView';
import type { Leaf, ViewState } from '@/ui/api';
import { fakeApp, fakeGit, fakeStore, makeCommits } from './git_history_testkit';

if (!('ResizeObserver' in globalThis)) {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  };
}

const flush = async (n = 10) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

function mount(total: number, state: Record<string, unknown> = {}) {
  const commits = makeCommits(total, { refsAt: { 0: ['HEAD', 'main', 'origin/main'], 2: ['tag: v1.0'] } });
  const fake = fakeGit({ commits });
  const h = fakeApp();
  const store = fakeStore(fake);
  const openDiff = vi.fn();
  const flows = createGitFlows(h.app, store, { openDiff, openHistory: () => {} });
  const [vs, setVs] = createSignal<ViewState>({ type: 'git-history', state });
  const leaf = {
    viewState: vs,
    patchState: (p: Record<string, unknown>) => setVs((s) => ({ ...s, state: { ...s.state, ...p } })),
  } as unknown as Leaf;
  const host = document.createElement('div');
  document.body.append(host);
  const dispose = render(() => createComponent(HistoryView, { app: h.app, store, flows, openDiff, leaf }), host);
  return { fake, host, dispose, openDiff };
}

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  document.body.innerHTML = '';
});

describe('history view', () => {
  it('reads the first page and renders only the rows near the viewport', async () => {
    const m = mount(1000);
    cleanup = m.dispose;
    await flush();
    expect(m.fake.logRequests[0]).toMatchObject({ limit: 200, skip: 0, all: true });
    const rows = m.host.querySelectorAll('.gh-row');
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.length).toBeLessThan(60);
    expect(m.host.querySelector('.gh-chip-head')?.textContent).toBe('HEAD');
    expect(m.host.querySelector('.gh-chip-remote')?.textContent).toBe('origin/main');
    expect(m.host.querySelector('.gh-chip-tag')?.textContent).toBe('v1.0');
    expect(m.host.querySelector('.gh-graph')).not.toBeNull();
  });

  it('asks for the next page by skip when the list scrolls near its end', async () => {
    const m = mount(1000);
    cleanup = m.dispose;
    await flush();
    expect(m.fake.logRequests).toHaveLength(1);
    const list = m.host.querySelector<HTMLElement>('.gh-list')!;
    list.scrollTop = 180 * 26;
    list.dispatchEvent(new Event('scroll'));
    await new Promise((r) => setTimeout(r, 50));
    await flush();
    expect(m.fake.logRequests.map((r) => r.skip)).toEqual([0, 200]);
  });

  it('stops asking once a page comes back short', async () => {
    const m = mount(230);
    cleanup = m.dispose;
    await flush();
    const list = m.host.querySelector<HTMLElement>('.gh-list')!;
    for (let i = 0; i < 3; i++) {
      list.scrollTop = 1e6;
      list.dispatchEvent(new Event('scroll'));
      await new Promise((r) => setTimeout(r, 50));
      await flush();
    }
    expect(m.fake.logRequests.map((r) => r.skip)).toEqual([0, 200]);
  });

  it('hides the graph and ignores all-branches when the log is limited to a path', async () => {
    const m = mount(20, { path: 'notes/a.md' });
    cleanup = m.dispose;
    await flush();
    expect(m.fake.logRequests[0]).toMatchObject({ path: 'notes/a.md', all: undefined });
    expect(m.host.querySelector('.gh-graph')).toBeNull();
    expect(m.host.querySelector('.gh-path-chip')?.textContent).toContain('a.md');
  });

  it('moves with the arrow keys and opens changes on Enter', async () => {
    const m = mount(20);
    cleanup = m.dispose;
    await flush();
    const list = m.host.querySelector<HTMLElement>('.gh-list')!;
    const press = (key: string) => list.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    // The first commit is selected on load.
    press('ArrowDown');
    await flush(2);
    expect(m.host.querySelector('.gh-row.is-selected .gh-subject')?.textContent).toBe('Commit number 19');
    press('Enter');
    expect(m.openDiff).toHaveBeenCalledOnce();
    expect(m.openDiff.mock.calls[0][1].request).toMatchObject({ kind: 'commit' });
    expect(m.openDiff.mock.calls[0][1].request.ref).toBe(`${'0'.repeat(38)}13`);
  });

  it('shows the describe string and the fuller detail fields for the selected commit', async () => {
    const m = mount(20);
    cleanup = m.dispose;
    await flush();
    expect(m.host.querySelector('.gh-describe')?.textContent).toBe('v1.0-3-gabc1234');
    const labels = [...m.host.querySelectorAll('.gh-meta-label')].map((e) => e.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Author', 'Committer', 'Commit', 'Parent']));
    expect(m.host.querySelector('.gh-file-name')?.textContent).toBe('a.md');
  });

  it('shows an empty state when nothing matches', async () => {
    const m = mount(0);
    cleanup = m.dispose;
    await flush();
    expect(m.host.querySelector('.ps-empty-title')?.textContent).toBe('No commits yet');
  });
});
