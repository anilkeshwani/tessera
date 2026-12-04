// @vitest-environment happy-dom
import { createRoot } from 'solid-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';
import { createConcordance } from '@/features/skin/panes/concordance';

let dispose: (() => void) | undefined;
const observe = vi.fn();
const disconnect = vi.fn();
const observer = vi.fn();

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor() { observer(); }
    observe = observe;
    disconnect = disconnect;
  });
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  applyLayout(defaultLayout());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mount() {
  const el = document.createElement('div');
  createRoot((cleanup) => {
    dispose = cleanup;
    createConcordance(() => el);
  });
  return el;
}

describe('concordance observer lifetime', () => {
  it('does not start after the option is disabled in the same turn', async () => {
    applyLayout(mergeLayout({ searchResults: 'concordance' }));
    mount();
    applyLayout(defaultLayout());
    await Promise.resolve();
    expect(observer).not.toHaveBeenCalled();
  });

  it('does not start after the pane is disposed in the same turn', async () => {
    applyLayout(mergeLayout({ searchResults: 'concordance' }));
    mount();
    dispose!();
    await Promise.resolve();
    expect(observer).not.toHaveBeenCalled();
  });

  it('observes when enabled and disconnects when disabled', async () => {
    const el = mount();
    applyLayout(mergeLayout({ searchResults: 'concordance' }));
    await Promise.resolve();
    expect(observe).toHaveBeenCalledWith(el);
    applyLayout(defaultLayout());
    expect(disconnect).toHaveBeenCalledTimes(1);
    applyLayout(mergeLayout({ searchResults: 'concordance' }));
    await Promise.resolve();
    expect(observe).toHaveBeenCalledTimes(2);
    dispose!();
    expect(disconnect).toHaveBeenCalledTimes(2);
  });
});
