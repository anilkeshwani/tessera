import { describe, expect, it } from 'vitest';
import { comparePaths, deletePath, escapeKey, formatPath, getPath, nestedPaths, parsePath, renamePathKey, resolvePath, setPath } from '@/core/metadata/propertyPath';

const fm = () => ({
  author: { name: 'Ada', meta: { review: { status: 'open' } } },
  items: [{ title: 'One' }, { title: 'Two', tags: ['a'] }],
  'v1.2': 'dotted',
  'a.b': 'literal',
  a: { b: 'nested' },
  list: ['x', 'y'],
  Mixed: { Case: 1 },
});

describe('property paths', () => {
  it('formats and parses with escaped dots and backslashes', () => {
    expect(formatPath(['meta', 'v1.2', 0, 'a\\b'])).toBe('meta.v1\\.2.0.a\\\\b');
    expect(parsePath('meta.v1\\.2.0.a\\\\b')).toEqual(['meta', 'v1.2', '0', 'a\\b']);
    expect(parsePath(escapeKey('x.y'))).toEqual(['x.y']);
  });

  it('gets nested values, list items and escaped keys', () => {
    const o = fm();
    expect(getPath(o, 'author.name')).toBe('Ada');
    expect(getPath(o, 'author.meta.review.status')).toBe('open');
    expect(getPath(o, 'items.0.title')).toBe('One');
    expect(getPath(o, 'items.1.tags.0')).toBe('a');
    expect(getPath(o, 'v1\\.2')).toBe('dotted');
    expect(getPath(o, 'list.5')).toBeUndefined();
    expect(getPath(o, 'author.name.x')).toBeUndefined();
    expect(getPath(o, 'mixed.case')).toBe(1);
  });

  it('prefers a literal top-level key over a path', () => {
    expect(getPath(fm(), 'a.b')).toBe('literal');
    expect(getPath(fm(), 'a\\.b')).toBe('literal');
    expect(resolvePath(fm(), 'a.b')).toEqual(['a.b']);
  });

  it('resolves to the keys as written', () => {
    expect(resolvePath(fm(), 'mixed.case')).toEqual(['Mixed', 'Case']);
    expect(resolvePath(fm(), 'items.1.title')).toEqual(['items', 1, 'title']);
    expect(resolvePath(fm(), 'nope.x')).toBeNull();
  });

  it('sets values, creating groups on the way and keeping key casing', () => {
    const o: Record<string, any> = fm();
    expect(setPath(o, 'author.role', 'lead')).toBe(true);
    expect(o.author.role).toBe('lead');
    expect(setPath(o, 'new.deep.key', 1)).toBe(true);
    expect(o.new).toEqual({ deep: { key: 1 } });
    expect(setPath(o, 'items.1.title', 'Second')).toBe(true);
    expect(o.items[1].title).toBe('Second');
    expect(setPath(o, 'mixed.case', 2)).toBe(true);
    expect(o.Mixed).toEqual({ Case: 2 });
    expect(setPath(o, 'author.name.first', 'x')).toBe(false);
    expect(setPath(o, 'list.9', 'z')).toBe(false);
  });

  it('deletes nested keys and list items', () => {
    const o: Record<string, any> = fm();
    expect(deletePath(o, 'author.meta')).toBe(true);
    expect(o.author).toEqual({ name: 'Ada' });
    expect(deletePath(o, 'items.0')).toBe(true);
    expect(o.items).toEqual([{ title: 'Two', tags: ['a'] }]);
    expect(deletePath(o, 'missing.key')).toBe(false);
  });

  it('renames a key in place and refuses a clash', () => {
    const o: Record<string, any> = fm();
    expect(renamePathKey(o, 'author.name', 'fullName')).toBe(true);
    expect(Object.keys(o.author)).toEqual(['fullName', 'meta']);
    expect(renamePathKey(o, 'author.meta', 'FULLNAME')).toBe(false);
    expect(renamePathKey(o, 'items.0', 'x')).toBe(false);
  });

  it('lists nested paths below the top level, with lists of mappings as numbered groups', () => {
    const paths = nestedPaths(fm()).map((p) => `${p.path}${p.group ? '/' : ''}`);
    expect(paths).toEqual([
      'author.name', 'author.meta/', 'author.meta.review/', 'author.meta.review.status',
      'items.0/', 'items.0.title', 'items.1/', 'items.1.title', 'items.1.tags',
      'a.b', 'Mixed.Case',
    ]);
  });

  it('orders paths so children follow their parent and list indexes sort numerically', () => {
    const paths = ['items.10.title', 'items.2', 'author.name', 'items.10', 'author', 'items.2.title'];
    expect(paths.sort(comparePaths)).toEqual(['author', 'author.name', 'items.2', 'items.2.title', 'items.10', 'items.10.title']);
  });
});

describe('prototype safety', () => {
  it('refuses paths that would reach the prototype chain', async () => {
    const { setPath, renamePathKey } = await import('@/core/metadata/propertyPath');
    const obj: Record<string, unknown> = { a: { b: 1 } };
    expect(setPath(obj, '__proto__.polluted', 'x')).toBe(false);
    expect(setPath(obj, 'a.constructor.prototype.polluted', 'x')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(renamePathKey(obj, 'a.b', '__proto__')).toBe(false);
    expect(Object.getPrototypeOf(obj.a)).toBe(Object.prototype);
  });
});
