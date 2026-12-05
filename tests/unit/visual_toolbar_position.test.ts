import { describe, expect, it } from 'vitest';
import { toolbarTop } from '@/editor/visual/toolbarPosition';

describe('visual selection toolbar position', () => {
  it('leaves a gap above the selection when the space is clear', () => {
    expect(toolbarTop(200, 224, 40, 8, 80, 800, 100)).toBe(152);
  });
  it('flips below a selection beside a heading', () => {
    expect(toolbarTop(200, 224, 40, 8, 80, 800, 180)).toBe(232);
  });
  it('flips below a multiline selection near the top of the pane', () => {
    expect(toolbarTop(90, 224, 40, 8, 80, 800, 0)).toBe(232);
  });
  it('keeps the toolbar inside a pane when there is no room below', () => {
    expect(toolbarTop(740, 764, 40, 8, 80, 800, 0)).toBe(692);
  });
});
