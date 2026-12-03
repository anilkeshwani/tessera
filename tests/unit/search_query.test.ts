import { describe, expect, it } from 'vitest';
import { parseQuery, validateQuery } from '@/core/search/query';

describe('parseQuery', () => {
  it('parses words, phrases and OR precedence', () => {
    expect(parseQuery('a b OR c d')).toEqual({
      type: 'or',
      children: [
        { type: 'and', children: [{ type: 'term', value: 'a', phrase: false }, { type: 'term', value: 'b', phrase: false }] },
        { type: 'and', children: [{ type: 'term', value: 'c', phrase: false }, { type: 'term', value: 'd', phrase: false }] },
      ],
    });
    expect(parseQuery('"say \\"hi\\""')).toEqual({ type: 'term', value: 'say "hi"', phrase: true });
    expect(parseQuery('   ')).toBeNull();
    expect(parseQuery('or')).toEqual({ type: 'term', value: 'or', phrase: false });
  });

  it('parses groups, negation and regex', () => {
    expect(parseQuery('a (b OR c) -d -(e f) /\\d{4}/')).toEqual({
      type: 'and',
      children: [
        { type: 'term', value: 'a', phrase: false },
        { type: 'or', children: [{ type: 'term', value: 'b', phrase: false }, { type: 'term', value: 'c', phrase: false }] },
        { type: 'not', child: { type: 'term', value: 'd', phrase: false } },
        { type: 'not', child: { type: 'and', children: [{ type: 'term', value: 'e', phrase: false }, { type: 'term', value: 'f', phrase: false }] } },
        { type: 'regex', source: '\\d{4}' },
      ],
    });
    expect(parseQuery('/usr')).toEqual({ type: 'term', value: '/usr', phrase: false });
    expect(parseQuery('a - b')).toMatchObject({ children: [{ value: 'a' }, { value: '-' }, { value: 'b' }] });
  });

  it('parses operators with nested values', () => {
    expect(parseQuery('path:"Daily notes/2022"')).toEqual({ type: 'op', op: 'path', child: { type: 'term', value: 'Daily notes/2022', phrase: true } });
    expect(parseQuery('task:(call OR email)')).toMatchObject({ type: 'op', op: 'task', child: { type: 'or' } });
    expect(parseQuery('-line:(mix flour)')).toMatchObject({ type: 'not', child: { type: 'op', op: 'line', child: { type: 'and' } } });
    expect(parseQuery('path:/\\d{4}/')).toMatchObject({ type: 'op', op: 'path', child: { type: 'regex' } });
    expect(parseQuery('tag:#work')).toMatchObject({ type: 'op', op: 'tag', child: { value: '#work' } });
    expect(parseQuery('match-case:Foo')).toMatchObject({ type: 'op', op: 'match-case' });
    expect(parseQuery('http://x')).toEqual({ type: 'term', value: 'http://x', phrase: false });
  });

  it('parses properties', () => {
    expect(parseQuery('[status]')).toEqual({ type: 'prop', name: 'status', value: null });
    expect(parseQuery('[status:null]')).toEqual({ type: 'prop', name: 'status', value: { kind: 'null' } });
    expect(parseQuery('[duration:>5]')).toEqual({ type: 'prop', name: 'duration', value: { kind: 'cmp', op: '>', num: 5 } });
    expect(parseQuery('[duration:"<=2.5"]')).toEqual({ type: 'prop', name: 'duration', value: { kind: 'cmp', op: '<=', num: 2.5 } });
    expect(parseQuery('[status:Draft OR Published]')).toMatchObject({ type: 'prop', value: { kind: 'query', query: { type: 'or' } } });
  });

  it('reports syntax errors', () => {
    expect(validateQuery('a b')).toBeNull();
    expect(validateQuery('(a b')).toBe('Missing closing parenthesis');
    expect(validateQuery('a)')).toBe('Unexpected ")"');
    expect(validateQuery('"open')).toBe('Unclosed quote');
    expect(validateQuery('a OR')).toBe('Expected a term after OR');
    expect(validateQuery('OR a')).toBe('OR needs a term on both sides');
    expect(validateQuery('()')).toBe('Empty group');
    expect(validateQuery('file: x')).toBe('"file:" needs a value');
    expect(validateQuery('[status')).toBe('Missing "]"');
    expect(validateQuery('[:x]')).toBe('Property name is missing');
    expect(validateQuery('/a(/')).toMatch(/^Invalid regular expression/);
  });
});
