// @vitest-environment happy-dom
import { createRoot } from 'solid-js';
import { afterEach, describe, expect, it } from 'vitest';
import { applyLayout, defaultLayout, mergeLayout } from '@/core/skin/layout';
import { createConcordance } from '@/features/skin/panes/concordance';

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  applyLayout(defaultLayout());
});

describe('concordance switch', () => {
  it('follows the layout option at any pane width', () => {
    let on!: () => boolean;
    createRoot((cleanup) => {
      dispose = cleanup;
      on = createConcordance();
    });
    expect(on()).toBe(false);
    applyLayout(mergeLayout({ searchResults: 'concordance' }));
    expect(on()).toBe(true);
    applyLayout(defaultLayout());
    expect(on()).toBe(false);
  });

  it('stops following the option after the pane is disposed', () => {
    let on!: () => boolean;
    createRoot((cleanup) => {
      dispose = cleanup;
      on = createConcordance();
    });
    dispose!();
    applyLayout(mergeLayout({ searchResults: 'concordance' }));
    expect(on()).toBe(false);
  });
});
