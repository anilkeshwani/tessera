import { describe, expect, it } from 'vitest';
import type { App } from '../../src/core/app';
import { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { locateTaskLine, rewriteTaskLine, writePickedDue } from '../../src/features/panes/tasks/taskActions';
import { setTaskDue, toggleTaskLine } from '../../src/features/panes/tasks/taskParser';

describe('locateTaskLine', () => {
  const lines = ['# Todo', '- [ ] buy milk', '- [ ] pay rent'];

  it('uses the indexed line when it still holds the task', () => {
    expect(locateTaskLine(lines, 2, { status: ' ', text: 'pay rent' })).toBe(2);
  });

  it('follows the task when a line was inserted above it', () => {
    const shifted = ['# Todo', '- [ ] new task', '- [ ] buy milk', '- [ ] pay rent'];
    expect(locateTaskLine(shifted, 1, { status: ' ', text: 'buy milk' })).toBe(2);
  });

  it('matches a task whose line ends with a block ID', () => {
    expect(locateTaskLine(['- [ ] buy milk ^abc-1'], 0, { status: ' ', text: 'buy milk' })).toBe(0);
  });

  it('refuses when the status no longer matches', () => {
    expect(locateTaskLine(['- [x] buy milk'], 0, { status: ' ', text: 'buy milk' })).toBe(-1);
  });

  it('refuses when the task is gone', () => {
    expect(locateTaskLine(['- [ ] other'], 0, { status: ' ', text: 'buy milk' })).toBe(-1);
  });

  it('refuses when several lines match', () => {
    const dup = ['- [ ] other', '- [ ] buy milk', '- [ ] buy milk'];
    expect(locateTaskLine(dup, 0, { status: ' ', text: 'buy milk' })).toBe(-1);
  });
});

describe('rewriteTaskLine', () => {
  function fakeApp(content: string) {
    const state = { content, notices: 0 };
    const app = {
      vault: { process: async (_p: string, fn: (t: string) => string) => { state.content = fn(state.content); } },
      ui: { notice: () => { state.notices++; } },
    } as unknown as App;
    return { app, state };
  }

  it('edits CRLF files and keeps their line endings', async () => {
    const { app, state } = fakeApp('# Todo\r\n- [ ] buy milk\r\n');
    expect(await rewriteTaskLine(app, 'a.md', 1, { status: ' ', text: 'buy milk' }, (l) => l.replace('[ ]', '[x]'))).toBe(true);
    expect(state.content).toBe('# Todo\r\n- [x] buy milk\r\n');
  });

  it('edits tasks inside block quotes and callouts', async () => {
    const { app, state } = fakeApp('> [!todo]\n> - [ ] pay\n');
    expect(await rewriteTaskLine(app, 'a.md', 1, { status: ' ', text: 'pay' }, (l) => toggleTaskLine(setTaskDue(l, '2026-12-08')))).toBe(true);
    expect(state.content).toMatch(/^> \[!todo\]\n> - \[x\] pay .*2026-12-08\n$/);
  });

  it('leaves the file alone and shows a notice when the task is gone', async () => {
    const { app, state } = fakeApp('- [ ] other\n');
    expect(await rewriteTaskLine(app, 'a.md', 0, { status: ' ', text: 'buy milk' }, (l) => l.replace('[ ]', '[x]'))).toBe(false);
    expect(state.content).toBe('- [ ] other\n');
    expect(state.notices).toBe(1);
  });
});

describe('setTaskDue with round-bracket fields', () => {
  it('replaces the existing field and keeps its brackets', () => {
    expect(setTaskDue('- [ ] pay (due:: 2026-01-01)', '2026-12-08')).toBe('- [ ] pay (due:: 2026-12-08)');
    expect(setTaskDue('- [ ] pay [due:: 2026-01-01]', '2026-12-08')).toBe('- [ ] pay [due:: 2026-12-08]');
    expect(setTaskDue('- [ ] pay (due:: 2026-01-01) next', null)).toBe('- [ ] pay next');
  });
});

describe('writePickedDue', () => {
  function fakeView(doc: string, connected = true) {
    const view = {
      dom: { isConnected: connected },
      state: { doc: Text.of(doc.split('\n')) },
      dispatch: (tr: { changes: { from: number; to: number; insert: string } }) => {
        const { from, to, insert } = tr.changes;
        view.state = { doc: view.state.doc.replace(from, to, Text.of([insert])) };
      },
    };
    return view;
  }

  it('writes to the pinned line', () => {
    const v = fakeView('# A\n- [ ] pay');
    expect(writePickedDue(v as unknown as EditorView, { number: 2, text: '- [ ] pay' }, '2026-12-08')).toBe(true);
    expect(v.state.doc.toString()).toContain('- [ ] pay \u{1F4C5} 2026-12-08');
  });

  it('refuses when the pinned line now holds other text', () => {
    const v = fakeView('# A\n- [ ] other');
    expect(writePickedDue(v as unknown as EditorView, { number: 2, text: '- [ ] pay' }, '2026-12-08')).toBe(false);
    expect(v.state.doc.toString()).toBe('# A\n- [ ] other');
  });

  it('refuses when the editor is gone', () => {
    const v = fakeView('- [ ] pay', false);
    expect(writePickedDue(v as unknown as EditorView, { number: 1, text: '- [ ] pay' }, '2026-12-08')).toBe(false);
  });
});
