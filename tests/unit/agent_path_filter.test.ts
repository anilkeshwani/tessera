import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPathFilter } from '@/features/agent/pathFilter';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('searches once the typing pauses, and only for the last text', async () => {
  const includes = vi.spyOn(String.prototype, 'includes');
  try {
    const filter = createPathFilter([{ path: 'Plans/A.md' }, { path: 'b.md' }]);
    expect(filter('')).toEqual([{ path: 'Plans/A.md' }, { path: 'b.md' }]);
    includes.mockClear();
    const first = filter('p');
    vi.advanceTimersByTime(100);
    const second = filter('PLANS');
    expect(await first).toEqual([]);
    vi.advanceTimersByTime(119);
    expect(includes).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(await second).toEqual([{ path: 'Plans/A.md' }]);
  } finally {
    includes.mockRestore();
  }
});

it('stops at 200 matches', () => {
  const read = vi.fn();
  const entries = Array.from({ length: 1000 }, (_, i) => ({ path: `${i}.md` }));
  const lower = vi.spyOn(String.prototype, 'includes').mockImplementation(() => (read(), true));
  const found = createPathFilter(entries)('');
  lower.mockRestore();
  expect(found).toHaveLength(200);
  expect(read).toHaveBeenCalledTimes(200);
});
