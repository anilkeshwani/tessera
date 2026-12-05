// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { installElectronBridge } from '@/platform/electronBridge';

vi.mock('@/platform/menuKeymap', () => ({ installMenuKeymap: () => () => {} }));
vi.mock('@/platform/memoryRelease', () => ({ releaseAfterIndexing: async () => false, releaseAfterBursts: () => () => {} }));

it('shares repeated close requests and waits for editor and workspace saves', async () => {
  let request!: () => Promise<void>;
  let finishEditor!: () => void;
  let finishWorkspace!: () => void;
  const editor = new Promise<void>((resolve) => { finishEditor = resolve; });
  const workspace = new Promise<void>((resolve) => { finishWorkspace = resolve; });
  const native = {
    onFlushRequest: (handler: () => Promise<void>) => { request = handler; return () => {}; },
    onCommand: () => () => {},
  } as unknown as NonNullable<Window['tesseraNative']>;
  window.tesseraNative = native;
  const flush = vi.fn(() => workspace);
  const app = { platform: { shell: 'electron' }, workspace: { flush }, settings: { flush: vi.fn(async () => {}) } } as unknown as App;
  const onFlush = vi.fn((event: Event) => (event as CustomEvent<Promise<void>[]>).detail.push(editor));
  window.addEventListener('tessera:flush', onFlush);
  const off = installElectronBridge(app);
  try {
    const first = request();
    expect(request()).toBe(first);
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledTimes(1);
    let done = false;
    void first.then(() => { done = true; });
    finishEditor();
    await Promise.resolve();
    expect(done).toBe(false);
    finishWorkspace();
    await first;
    expect(done).toBe(true);
  } finally { off(); window.removeEventListener('tessera:flush', onFlush); delete window.tesseraNative; }
});
