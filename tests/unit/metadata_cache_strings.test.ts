import { describe, expect, it } from 'vitest';
import { shareCacheStrings } from '@/core/metadata';
import { parseMarkdown } from '@/core/metadata/parse';

const NOTE = '# Title\n\nSee [[Target#Part]] and [[Target]] #tag/x\n\n- [ ] open\n- [x] done\n\n![[pic.png]]\n';

describe('shareCacheStrings', () => {
  it('keeps every value and the shape of the cache', () => {
    const cache = parseMarkdown(NOTE);
    const before = JSON.stringify(cache);
    shareCacheStrings(cache, new Map());
    expect(JSON.stringify(cache)).toBe(before);
  });

  it('collects one entry per distinct repeated string across notes', () => {
    const pool = new Map<string, string>();
    for (let i = 0; i < 50; i++) shareCacheStrings(structuredClone(parseMarkdown(NOTE)), pool);
    expect([...pool.keys()].sort()).toEqual(['', ' ', '#Part', '#tag/x', 'Target', 'heading', 'list', 'paragraph', 'pic.png', 'x'].sort());
  });
});
