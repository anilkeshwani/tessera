import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '@/core/frontmatter';
import { applyTagChange, mapTag, noteTagKeys } from '@/features/panes/tags/tagRewrite';

const rename = (from: string, to: string) => ({ kind: 'rename' as const, from, to });
const del = (tag: string) => ({ kind: 'delete' as const, tag });

describe('mapTag', () => {
  it('matches case-insensitively, covers children and keeps the new casing', () => {
    expect(mapTag('#Work', rename('work', 'Job'))).toBe('Job');
    expect(mapTag('work/Meeting', rename('WORK', 'job'))).toBe('job/Meeting');
    expect(mapTag('workshop', rename('work', 'job'))).toBeUndefined();
    expect(mapTag('#work/x', del('work'))).toBeNull();
  });
});

describe('applyTagChange: places a tag can be', () => {
  it('renames inline tags at line start, after spaces, in lists, quotes, callouts, tables and headings', () => {
    const text = ['#work at start', 'mid #work text', '- item #work', '> quote #work', '> [!note] #work', '| a | #work |', '## Heading #work', 'end #work'].join('\n');
    const r = applyTagChange(text, rename('work', 'job'));
    expect(r.count).toBe(8);
    expect(r.text).toBe(text.replace(/#work/g, '#job'));
  });

  it('renames nested children and keeps their suffix casing', () => {
    const r = applyTagChange('#work/Alpha #Work/beta/Gamma #workshop', rename('work', 'Job'));
    expect(r.text).toBe('#Job/Alpha #Job/beta/Gamma #workshop');
    expect(r.count).toBe(2);
  });

  it('renames a parent to a nested name (convert to nested)', () => {
    expect(applyTagChange('#work #work/x', rename('work', 'areas/work')).text).toBe('#areas/work #areas/work/x');
  });

  it('rewrites frontmatter block lists, flow lists and strings, with and without "#"', () => {
    const block = '---\ntags:\n  - work   # keep this comment\n  - "#work/x"\n  - other\n---\nbody\n';
    expect(applyTagChange(block, rename('work', 'job')).text).toBe('---\ntags:\n  - job   # keep this comment\n  - "#job/x"\n  - other\n---\nbody\n');
    expect(applyTagChange('---\ntags: [work, other]\n---\n', rename('work', 'job')).text).toBe('---\ntags: [job, other]\n---\n');
    expect(applyTagChange('---\ntags: work, other\n---\n', rename('work', 'job')).text).toBe('---\ntags: job, other\n---\n');
    expect(applyTagChange('---\ntags: "#work #other"\n---\n', rename('work', 'job')).text).toBe('---\ntags: "#job #other"\n---\n');
    expect(applyTagChange('---\ntags: work\n---\n', rename('work', 'job')).text).toBe('---\ntags: job\n---\n');
  });

  it('counts frontmatter and inline occurrences together', () => {
    const r = applyTagChange('---\ntags: [work]\n---\nText #work and #work/x\n', rename('work', 'job'));
    expect(r.count).toBe(3);
  });

  it('merges into an existing tag without duplicating list items', () => {
    const r = applyTagChange('---\ntags:\n  - work\n  - job\n---\n#work #job\n', rename('work', 'job'));
    expect(parseFrontmatter(r.text)).toEqual({ tags: ['job'] });
    expect(r.text).toBe('---\ntags:\n  - job\n---\n#job #job\n');
  });

  it('deletes inline tags with one neighboring space and frontmatter items line by line', () => {
    const r = applyTagChange('---\ntitle: T # c\ntags:\n  - work\n  - other\n---\nA #work b #work/x\n#work\n', del('work'));
    expect(r.text).toBe('---\ntitle: T # c\ntags:\n  - other\n---\nA b\n\n');
    expect(r.count).toBe(4);
    expect(applyTagChange('---\ntags: [work]\n---\n', del('work')).text).toBe('---\ntags: []\n---\n');
  });

  it('keeps CRLF line endings', () => {
    const r = applyTagChange('---\r\ntags:\r\n  - work\r\n---\r\nx #work\r\n', rename('work', 'job'));
    expect(r.text).toBe('---\r\ntags:\r\n  - job\r\n---\r\nx #job\r\n');
  });
});

describe('applyTagChange: places a tag cannot be', () => {
  const untouched = (text: string) => {
    const r = applyTagChange(text, rename('work', 'job'));
    expect(r.text).toBe(text);
    expect(r.count).toBe(0);
  };

  it('leaves fenced and indented code alone', () => {
    untouched('```\n#work\n```\n');
    untouched('~~~md\n#work\n~~~\n');
    untouched('    #work in indented code\n');
  });

  it('leaves inline code, math and comments alone', () => {
    untouched('Use `#work` here');
    untouched('``a #work b``');
    untouched('$x #work$ and $$#work$$');
    untouched('%% #work %%');
  });

  it('leaves URLs, link targets, heading anchors and words with # inside alone', () => {
    untouched('https://example.org/#work');
    untouched('[[Note#work]] and [[Note#work|alias]]');
    untouched('[label](Note.md#work) and [x](https://e.org/a#work)');
    untouched('issue#work and C#work');
    untouched('# work is a heading, not a tag');
    untouched('#123 is a number');
  });

  it('leaves other frontmatter keys and similar tags alone', () => {
    untouched('---\ntopic: work\ntag_list: [work]\n---\n#workshop #worker\n');
  });
});

describe('noteTagKeys', () => {
  it('lists inline and frontmatter tags with ancestors, lowercased', () => {
    const keys = noteTagKeys('---\ntags: [A/B]\n---\n#c/D\n');
    expect([...keys].sort()).toEqual(['#a', '#a/b', '#c', '#c/d']);
  });
});
