import { expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { searchState } from '@/features/panes/search/state';
import { ReplaceModel } from '@/features/panes/replace/replaceModel';
import { scanText, type Needle } from '@/core/replace/pattern';

it('requires an explicit preview for each query or replacement and after closing the replace row', () => {
  const app = { settings: { data: () => ({}), setData: vi.fn() } } as unknown as App;
  const state = searchState(app);
  state.setQuery('cat');
  state.setReplacement('dog');
  state.requestPreview();
  expect(state.preview()).toBe(false);
  state.setReplaceOpen(true);
  expect(state.preview()).toBe(false);
  state.requestPreview();
  expect(state.preview()).toBe(true);
  for (const change of [() => state.setQuery('dog'), () => state.setReplacement('cat'), () => state.setWholeWord(true), () => state.setSkipCode(false), () => state.setReplaceOpen(false)]) {
    change();
    expect(state.preview()).toBe(false);
    state.requestPreview();
  }
});

it('counts only matches whose replacement changes the source text', async () => {
  const model = new ReplaceModel(async () => ['cat Cat scatter'], () => {});
  const needle: Needle = { kind: 'term', value: 'cat', phrase: false, cs: false, exact: false };
  await model.refresh(['Words.md'], needle, { skipCode: true, skipLinks: true }, { template: 'cat', preserveCase: false });
  expect(model.totals().matches).toBe(1);
  expect(model.snapshot().get('Words.md')?.include).toHaveLength(1);
  expect(scanText('cat Cat scatter', needle, { skipCode: true, skipLinks: true }).occ).toHaveLength(3);
});
