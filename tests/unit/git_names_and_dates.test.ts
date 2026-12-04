import { describe, expect, it } from 'vitest';
import { validateCommitish, validateRefName, validateRemoteUrl } from '@/features/git/flows/validate';
import { absoluteDate, relativeDate, shortHash, stashRef } from '@/features/git/history/format';

describe('validateRefName', () => {
  it.each(['main', 'feature/login', 'v1.2.3', 'fix_typo', 'a-b'])('accepts %s', (n) => expect(validateRefName(n)).toBeNull());
  it.each([
    ['', 'Enter a name'],
    ['two words', 'spaces'],
    ['-x', 'dash'],
    ['/x', 'slash'],
    ['x/', 'slash'],
    ['a//b', 'slashes'],
    ['a..b', 'dots'],
    ['a@{b', '@'],
    ['a~b', 'control'],
    ['a:b', 'control'],
    ['x.', 'dot'],
    ['x.lock', '.lock'],
    ['a/.hidden', 'dot'],
  ])('rejects %j', (n, hint) => expect(validateRefName(n)).toContain(hint));
});

describe('other validators', () => {
  it('checks remote URLs and commit-ish text', () => {
    expect(validateRemoteUrl('git@host:me/repo.git')).toBeNull();
    expect(validateRemoteUrl('/tmp/bare.git')).toBeNull();
    expect(validateRemoteUrl('a b')).not.toBeNull();
    expect(validateRemoteUrl('--upload-pack=x')).not.toBeNull();
    expect(validateCommitish('abc1234')).toBeNull();
    expect(validateCommitish('-x')).not.toBeNull();
  });
});

describe('relativeDate', () => {
  const now = Date.UTC(2026, 5, 15, 12, 0, 0);
  const ago = (s: number) => relativeDate(now / 1000 - s, now);
  it('picks the largest fitting unit', () => {
    expect(ago(10)).toBe('just now');
    expect(ago(120)).toBe('2 min ago');
    expect(ago(3 * 3600)).toBe('3 h ago');
    expect(ago(30 * 3600)).toBe('yesterday');
    expect(ago(4 * 86400)).toBe('4 d ago');
    expect(ago(15 * 86400)).toBe('2 w ago');
    expect(ago(90 * 86400)).toBe('3 mo ago');
    expect(ago(800 * 86400)).toBe('2 y ago');
    expect(relativeDate(now / 1000 + 600, now)).toBe('in the future');
  });
  it('formats absolute dates and hashes', () => {
    expect(absoluteDate(new Date(2026, 2, 7, 14, 5).getTime() / 1000)).toBe('2026-03-07 14:05');
    expect(shortHash('0123456789abcdef')).toBe('0123456');
    expect(stashRef(2)).toBe('stash@{2}');
  });
});
