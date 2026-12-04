import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { Emitter } from '@/core/events';

const writes = vi.hoisted(() => ({ resolve: [] as (() => void)[] }));
vi.mock('@/core/search', () => ({
  searchSettled: () => Promise.resolve(),
  searchNextWrite: () => new Promise<void>((r) => writes.resolve.push(r)),
}));

const { releaseAfterBursts } = await import('@/platform/memoryRelease');

function setup() {
  writes.resolve = [];
  const metadata = new Emitter<{ changed: [string, unknown] }>();
  const native = { releaseMemory: vi.fn() } as unknown as NonNullable<Window['tesseraNative']>;
  const off = releaseAfterBursts({ metadata, search: {} } as unknown as App, native);
  const change = (n: number) => {
    for (let i = 0; i < n; i++) metadata.emit('changed', `n${i}.md`, {});
  };
  const written = () => writes.resolve.forEach((r) => r());
  return { off, change, written, release: native.releaseMemory as unknown as ReturnType<typeof vi.fn> };
}

describe('memory release after bursts of changed notes', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('releases once the burst has been quiet and the search index has been written', async () => {
    const { change, release, written } = setup();
    change(600);
    await vi.advanceTimersByTimeAsync(4000);
    change(10);
    await vi.advanceTimersByTimeAsync(4000);
    written();
    await vi.advanceTimersByTimeAsync(500);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(release).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('releases without a search write after a bounded wait', async () => {
    const { change, release } = setup();
    change(600);
    await vi.advanceTimersByTimeAsync(5000 + 19_000);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('ignores small edits, also when they add up over a long session', () => {
    const { change, release } = setup();
    for (let m = 0; m < 10; m++) {
      change(100);
      vi.advanceTimersByTime(60_000);
    }
    expect(release).not.toHaveBeenCalled();
  });

  it('stops listening once disposed', async () => {
    const { change, release, off, written } = setup();
    change(600);
    written();
    off();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(release).not.toHaveBeenCalled();
  });
});
