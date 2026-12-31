// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createComponent, createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { Emitter } from '@/core/events';
import { setOpenDocs } from '@/editor/doc/openDocs';
import type { DocRegistry } from '@/editor/doc/registry';
import { openReview, REVIEW_VIEW, reviewViewDefinition } from '@/features/agent/review';
import { ReviewView } from '@/features/agent/review/ReviewView';
import type { AgentCheckpoints } from '@/features/agent/types';
import type { Leaf, ViewState } from '@/ui/api';

const lines = (...l: string[]) => l.map((x) => `${x}\n`).join('');
const BEFORE = lines('one', 'two', 'three');
const AFTER = lines('one', 'TWO', 'three');

type CheckpointFile = Awaited<ReturnType<AgentCheckpoints['read']>>;

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

async function mount(before: CheckpointFile, after: string | null, confirm = true) {
  const files = new Map<string, string>(after === null ? [] : [['A.md', after]]);
  const events = new Emitter<Record<string, unknown[]>>();
  const modify = vi.fn(async (path: string, text: string) => {
    files.set(path, text);
    events.emit('modify', { path });
  });
  const app = {
    vault: {
      get: (p: string) => (files.has(p) ? { path: p } : undefined),
      read: async (p: string) => files.get(p)!,
      modify,
      on: events.on.bind(events),
    },
    ui: { notice: vi.fn(), confirm: vi.fn(async () => confirm) },
    workspace: { openFile: vi.fn(async () => {}), openView: vi.fn() },
  } as unknown as App;
  const checkpoints = {
    read: vi.fn(async () => before),
    restore: vi.fn(async (_from: string, paths: string[]) => paths),
  } as unknown as AgentCheckpoints;
  const onReverted = vi.fn();
  const [viewState] = createSignal<ViewState>({ type: REVIEW_VIEW, state: { from: 'abc', path: 'A.md' } });
  const leaf = { viewState } as unknown as Leaf;
  const host = document.body.appendChild(document.createElement('div'));
  const deps = { app, checkpoints, onReverted };
  const start = () => (dispose = render(() => createComponent(ReviewView, { deps, leaf }), host));
  return { app, checkpoints, onReverted, files, events, modify, host, deps, start };
}

async function open(before: CheckpointFile, after: string | null, confirm = true) {
  const t = await mount(before, after, confirm);
  t.start();
  await tick();
  return t;
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const button = (host: ParentNode, text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!;
const rows = (host: ParentNode, kind: string) => [...host.querySelectorAll(`.ag-line[data-kind="${kind}"] .ag-line-text`)].map((e) => e.textContent);

describe('ReviewView', () => {
  it('renders the hunks and the summary', async () => {
    const { host } = await open({ text: BEFORE }, AFTER);
    expect(rows(host, 'del')).toEqual(['two']);
    expect(rows(host, 'add')).toEqual(['TWO']);
    expect(host.querySelector('.ag-review-stats')!.textContent).toBe('+1 \u22121');
    expect(host.querySelector('.ag-hunk-head')!.textContent).toContain('Lines 1 to 3');
    expect(host.querySelector('.ag-hunk-revert')!.getAttribute('aria-label')).toBe('Revert lines 1 to 3');
    expect(button(host, 'Revert file')).toBeDefined();
  });

  it('reverts a hunk and reports the path', async () => {
    const { host, files, onReverted, app } = await open({ text: BEFORE }, AFTER);
    button(host, 'Revert').click();
    await tick();
    expect(files.get('A.md')).toBe(BEFORE);
    expect(onReverted).toHaveBeenCalledWith(['A.md']);
    expect(app.ui.confirm).not.toHaveBeenCalled();
    expect(host.textContent).toContain('No changes since this checkpoint.');
  });

  it('does not write a stale hunk', async () => {
    const { host, files, modify, onReverted, app } = await open({ text: BEFORE }, AFTER);
    files.set('A.md', lines('one', 'other', 'three'));
    button(host, 'Revert').click();
    await tick();
    expect(modify).not.toHaveBeenCalled();
    expect(onReverted).not.toHaveBeenCalled();
    expect(app.ui.notice).toHaveBeenCalledWith('The note changed. Check the diff again.');
    expect(rows(host, 'add')).toEqual(['other']);
  });

  it('follows later changes to the file', async () => {
    const { host, files, events } = await open({ text: BEFORE }, BEFORE);
    expect(host.textContent).toContain('No changes since this checkpoint.');
    files.set('A.md', AFTER);
    events.emit('modify', { path: 'A.md' });
    await vi.waitFor(() => expect(rows(host, 'add')).toEqual(['TWO']));
  });

  it('shows an added file and deletes it after a confirmation', async () => {
    const { host, checkpoints, onReverted } = await open(null, AFTER);
    expect(rows(host, 'add')).toEqual(['one', 'TWO', 'three']);
    expect(host.querySelector('.ag-hunk-revert')).toBeNull();
    button(host, 'Delete file').click();
    await tick();
    expect(checkpoints.restore).toHaveBeenCalledWith('abc', ['A.md']);
    expect(onReverted).toHaveBeenCalledWith(['A.md']);
  });

  it('shows a deleted file with a restore button', async () => {
    const { host, checkpoints } = await open({ text: BEFORE }, null, false);
    expect(rows(host, 'del')).toEqual(['one', 'two', 'three']);
    button(host, 'Restore file').click();
    await tick();
    expect(checkpoints.restore).not.toHaveBeenCalled();
    expect(button(host, 'Open note').disabled).toBe(true);
  });

  it('offers only a whole restore for a binary file', async () => {
    const { host } = await open({ binary: true }, 'x');
    expect(host.textContent).toContain('This file is not text. It can only be restored as a whole.');
    expect(host.querySelector('.ag-hunk')).toBeNull();
    expect(button(host, 'Revert file')).toBeDefined();
  });

  it('shows a checkpoint failure and tries again', async () => {
    const t = await mount({ text: BEFORE }, AFTER);
    vi.mocked(t.checkpoints.read).mockRejectedValueOnce(new Error('git failed'));
    t.start();
    await tick();
    expect(t.host.querySelector('[role="alert"]')!.textContent).toContain('git failed');
    button(t.host, 'Try again').click();
    await tick();
    expect(t.host.querySelector('[role="alert"]')).toBeNull();
    expect(rows(t.host, 'add')).toEqual(['TWO']);
  });

  it('caps a very large diff and drops the revert button of the cut hunk', async () => {
    const big = lines(...Array.from({ length: 2500 }, (_, i) => `n${i}`));
    const { host } = await open({ text: '' }, big);
    expect(rows(host, 'add')).toHaveLength(2000);
    expect(host.textContent).toContain('Showing the first 2,000 changed lines.');
    expect(host.querySelector('.ag-hunk-revert')).toBeNull();
    expect(button(host, 'Revert file')).toBeDefined();
  });

  it('reads and reverts an unsaved editor buffer through the editor', async () => {
    const t = await mount({ text: BEFORE }, BEFORE);
    let text = AFTER;
    const model = {
      disposed: false,
      loadError: null,
      dirty: true,
      loaded: Promise.resolve(),
      doc: { toString: () => text },
      text: () => text,
      onModify: async () => {},
      setLineSeparator: () => {},
      replace: (from: number, to: number, insert: string) => (text = text.slice(0, from) + insert + text.slice(to)),
      flush: vi.fn(async () => {}),
    };
    setOpenDocs(t.app, { get: () => model } as unknown as DocRegistry);
    t.start();
    await tick();
    expect(rows(t.host, 'add')).toEqual(['TWO']);
    button(t.host, 'Revert').click();
    await tick();
    expect(text).toBe(BEFORE);
    expect(model.flush).toHaveBeenCalled();
    expect(t.modify).not.toHaveBeenCalled();
    expect(t.onReverted).toHaveBeenCalledWith(['A.md']);
  });
});

describe('review view registration', () => {
  it('names the tab and reuses it', async () => {
    const t = await mount({ text: BEFORE }, AFTER);
    const def = reviewViewDefinition(t.deps);
    expect(def.title!({ type: REVIEW_VIEW, state: { from: 'abc', path: 'dir/A.md' } })).toBe('Review A.md');
    openReview(t.app, { from: 'abc', path: 'A.md' });
    expect(t.app.workspace.openView).toHaveBeenCalledWith(REVIEW_VIEW, { state: { from: 'abc', path: 'A.md' } });
  });
});
