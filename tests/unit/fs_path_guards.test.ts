import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { isHiddenPath, isSafeExternalUrl, parseRange, parseTesseraUrl, parseVaultUrl, relativeInside, resolveInside } from '../../electron/pathGuards';
import { LRU } from '../../src/platform/lru';
import { mapLimit } from '../../src/platform/concurrency';

const root = path.resolve('/tmp/vault-root');

describe('resolveInside', () => {
  it('resolves ordinary paths and the root', () => {
    expect(resolveInside(root, 'a/b.md')).toBe(path.join(root, 'a', 'b.md'));
    expect(resolveInside(root, '')).toBe(root);
    expect(resolveInside(root, '/a')).toBe(path.join(root, 'a'));
  });
  it('rejects traversal in every spelling', () => {
    for (const bad of ['..', '../x', 'a/../../x', 'a\\..\\..\\x', '..\\x', 'a/../..']) {
      expect(() => resolveInside(root, bad), bad).toThrow(/escapes/);
    }
  });
  it('rejects a sibling folder that shares the root prefix', () => {
    expect(() => resolveInside(root, '../vault-root-evil/x')).toThrow();
  });
  it('rejects NUL bytes and non-strings', () => {
    expect(() => resolveInside(root, 'a\0b')).toThrow();
    expect(() => resolveInside(root, 5 as unknown as string)).toThrow();
  });
  it('allows dots inside names', () => {
    expect(resolveInside(root, '..hidden/x...md')).toBe(path.join(root, '..hidden', 'x...md'));
  });
});

describe('relativeInside and hidden paths', () => {
  it('returns POSIX relative paths or null', () => {
    expect(relativeInside(root, path.join(root, 'a', 'b'))).toBe('a/b');
    expect(relativeInside(root, root)).toBe('');
    expect(relativeInside(root, '/tmp/other')).toBeNull();
  });
  it('detects dot segments', () => {
    expect(isHiddenPath('a/.git/x')).toBe(true);
    expect(isHiddenPath('a/b.md')).toBe(false);
  });
});

describe('isSafeExternalUrl', () => {
  it('allows http, https and mailto only', () => {
    expect(isSafeExternalUrl('https://example.com')).toBe(true);
    expect(isSafeExternalUrl('http://example.com/x')).toBe(true);
    expect(isSafeExternalUrl('mailto:a@b.co')).toBe(true);
    for (const bad of ['file:///etc/passwd', 'javascript:alert(1)', 'ssh://x', 'vault://a/b', 'not a url', '']) expect(isSafeExternalUrl(bad), bad).toBe(false);
  });
});

describe('parseRange', () => {
  it('handles the usual forms', () => {
    expect(parseRange(null, 100)).toBeNull();
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 });
  });
  it('flags unsatisfiable ranges and ignores multi-range', () => {
    expect(parseRange('bytes=100-', 100)).toBe('unsatisfiable');
    expect(parseRange('bytes=9-2', 100)).toBe('unsatisfiable');
    expect(parseRange('bytes=-', 100)).toBe('unsatisfiable');
    expect(parseRange('bytes=0-1,5-6', 100)).toBeNull();
  });
});

describe('URL parsers', () => {
  it('parses tessera:// links', () => {
    expect(parseTesseraUrl('tessera://open?vault=abc&file=Notes%2FA.md')).toEqual({ vault: 'abc', file: 'Notes/A.md' });
    expect(parseTesseraUrl('tessera://open?vault=abc')).toEqual({ vault: 'abc', file: null });
    expect(parseTesseraUrl('tessera://other?vault=abc')).toBeNull();
    expect(parseTesseraUrl('https://open?vault=abc')).toBeNull();
  });
  it('parses vault:// URLs and decodes the path', () => {
    expect(parseVaultUrl('vault://abc-123/My%20Notes/a%20b.png')).toEqual({ id: 'abc-123', rel: '/My Notes/a b.png' });
    expect(parseVaultUrl('http://abc/x')).toBeNull();
  });
  it('lets traversal in a vault URL reach resolveInside', () => {
    const p = parseVaultUrl('vault://abc/%2e%2e%2f%2e%2e%2fetc%2fpasswd');
    expect(p).not.toBeNull();
    expect(() => resolveInside(root, p!.rel)).toThrow();
  });
});

describe('LRU', () => {
  it('evicts the least recently used entry and reports it', () => {
    const gone: string[] = [];
    const lru = new LRU<string, number>(2, (k) => gone.push(k));
    lru.set('a', 1);
    lru.set('b', 2);
    lru.get('a');
    lru.set('c', 3);
    expect(gone).toEqual(['b']);
    expect(lru.get('b')).toBeUndefined();
    lru.deleteWhere((k) => k === 'a');
    expect(gone).toEqual(['b', 'a']);
    lru.clear();
    expect(lru.size).toBe(0);
    expect(gone).toEqual(['b', 'a', 'c']);
  });
});

describe('mapLimit', () => {
  it('bounds concurrency and keeps order', async () => {
    let active = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBeLessThanOrEqual(3);
  });
});
