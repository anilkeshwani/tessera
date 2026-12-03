import { describe, expect, it } from 'vitest';
import { parseFrontmatter, splitFrontmatter, stringifyFrontmatter, updateFrontmatter } from '@/core/frontmatter';

describe('splitFrontmatter', () => {
  it('splits a block and reports the body offset', () => {
    const t = '---\na: 1\n---\nbody\n';
    expect(splitFrontmatter(t)).toMatchObject({ yaml: 'a: 1', body: 'body\n', bodyStart: 13 });
  });

  it('accepts an empty block, the "..." closer and a file that ends at the fence', () => {
    expect(splitFrontmatter('---\n---\nx').yaml).toBe('');
    expect(splitFrontmatter('---\na: 1\n...\nx').yaml).toBe('a: 1');
    expect(splitFrontmatter('---\na: 1\n---')).toMatchObject({ yaml: 'a: 1', body: '', bodyStart: 12 });
  });

  it('needs the fence on the first line and a closing fence', () => {
    expect(splitFrontmatter('\n---\na: 1\n---\n').yaml).toBeNull();
    expect(splitFrontmatter('---\na: 1\n').yaml).toBeNull();
    expect(splitFrontmatter('----\na: 1\n---\n').yaml).toBeNull();
  });
});

describe('parse and stringify', () => {
  it('returns null for invalid YAML or a non-mapping', () => {
    expect(parseFrontmatter('---\na: [\n---\n')).toBeNull();
    expect(parseFrontmatter('---\n- a\n---\n')).toBeNull();
    expect(parseFrontmatter('---\na: 1\na: 2\n---\n')).toEqual({ a: 2 });
    expect(parseFrontmatter('---\n{"a": 1}\n---\n')).toEqual({ a: 1 });
  });

  it('quotes wikilinks when stringifying', () => {
    const s = stringifyFrontmatter({ up: '[[Note]]', tags: ['a', 'b'] });
    expect(s).toBe('---\nup: "[[Note]]"\ntags:\n  - a\n  - b\n---\n');
    expect(stringifyFrontmatter({})).toBe('');
  });
});

describe('updateFrontmatter', () => {
  it('keeps key order, comments and the body byte for byte', () => {
    const t = '---\n# comment\nb: 1\na: "x"\nc: [1, 2]\n---\n\n  body  \r\n';
    const out = updateFrontmatter(t, (fm) => {
      fm.a = 'y';
      fm.d = true;
    });
    expect(out).toBe('---\n# comment\nb: 1\na: "y"\nc: [ 1, 2 ]\nd: true\n---\n\n  body  \r\n');
    expect(out.endsWith('---\n\n  body  \r\n')).toBe(true);
    expect(out.indexOf('b: 1')).toBeLessThan(out.indexOf('a:'));
    expect(out).toContain('# comment');
  });

  it('adds a block when there is none and removes an emptied one', () => {
    expect(updateFrontmatter('body', (fm) => void (fm.x = 1))).toBe('---\nx: 1\n---\nbody');
    expect(updateFrontmatter('---\nx: 1\n---\nbody', (fm) => void delete fm.x)).toBe('body');
    expect(updateFrontmatter('body', () => {})).toBe('body');
  });

  it('refuses to rewrite invalid YAML', () => {
    expect(() => updateFrontmatter('---\na: [\n---\nbody', () => {})).toThrow();
  });
});
