import { describe, expect, it } from 'vitest';
import { firstHeadingRepeatsTitle } from '@/editor/render/inlineTitle';

describe('firstHeadingRepeatsTitle', () => {
  it('matches a leading h1 equal to the file name', () => {
    expect(firstHeadingRepeatsTitle('# Field notes\n\nBody', 'Field notes')).toBe(true);
    expect(firstHeadingRepeatsTitle('#  field   NOTES  #\n', 'Field notes')).toBe(true);
  });
  it('skips frontmatter and blank lines', () => {
    expect(firstHeadingRepeatsTitle('---\ntitle: x\n---\n\n\n# Plan\n', 'Plan')).toBe(true);
  });
  it('ignores other headings, later headings and unclosed frontmatter', () => {
    expect(firstHeadingRepeatsTitle('## Plan\n', 'Plan')).toBe(false);
    expect(firstHeadingRepeatsTitle('Intro\n\n# Plan\n', 'Plan')).toBe(false);
    expect(firstHeadingRepeatsTitle('# Plan B\n', 'Plan')).toBe(false);
    expect(firstHeadingRepeatsTitle('---\ntitle: x\n# Plan\n', 'Plan')).toBe(false);
    expect(firstHeadingRepeatsTitle('# Plan\n', '')).toBe(false);
  });
});
