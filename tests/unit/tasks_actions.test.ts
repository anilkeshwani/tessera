import { describe, expect, it } from 'vitest';
import { locateTaskLine } from '../../src/features/panes/tasks/taskActions';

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
