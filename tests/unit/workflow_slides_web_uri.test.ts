import { describe, expect, it } from 'vitest';
import { splitSlides } from '@/features/workflow/slides/splitSlides';
import { isHttpUrl, parseHttpUrl } from '@/features/workflow/webviewer/url';
import { buildOpenUri, parseTesseraUri } from '@/features/workflow/uri/parseUri';

describe('splitSlides', () => {
  it('splits on --- lines and drops empty slides', () => {
    expect(splitSlides('# One\n\ntext\n\n---\n\n## Two\n\n---\n---\nThree\n')).toEqual(['# One\n\ntext', '## Two', 'Three']);
  });
  it('ignores frontmatter', () => {
    expect(splitSlides('---\ntitle: x\n---\nA\n\n---\nB')).toEqual(['A', 'B']);
  });
  it('ignores --- inside fenced code', () => {
    const src = 'A\n```md\n---\ninside\n```\n---\n~~~~\n---\n~~~~\nB';
    expect(splitSlides(src)).toEqual(['A\n```md\n---\ninside\n```', '~~~~\n---\n~~~~\nB']);
  });
  it('handles CRLF and a note without separators', () => {
    expect(splitSlides('a\r\n\r\n---\r\nb')).toEqual(['a', 'b']);
    expect(splitSlides('just text')).toEqual(['just text']);
    expect(splitSlides('')).toEqual([]);
  });
});

describe('parseHttpUrl', () => {
  it('accepts http and https', () => {
    expect(parseHttpUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(parseHttpUrl('http://example.com')).toBe('http://example.com/');
    expect(parseHttpUrl('example.com/path')).toBe('https://example.com/path');
    expect(parseHttpUrl('localhost:3000/x')).toBe('https://localhost:3000/x');
  });
  it('rejects other schemes', () => {
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', 'ftp://x.org', 'vbscript:x', 'blob:https://a.b/c', ' javascript:alert(1)', 'tessera://open?file=a']) {
      expect(parseHttpUrl(bad), bad).toBeNull();
    }
  });
  it('turns plain words into a search and refuses empty input', () => {
    expect(parseHttpUrl('hello world')).toMatch(/^https:\/\/duckduckgo\.com\/\?q=hello%20world$/);
    expect(parseHttpUrl('  ')).toBeNull();
    expect(parseHttpUrl('https://')).toBeNull();
  });
  it('checks stored values', () => {
    expect(isHttpUrl('https://a.b')).toBe(true);
    expect(isHttpUrl('javascript:1')).toBe(false);
    expect(isHttpUrl(5)).toBe(false);
  });
});

describe('parseTesseraUri', () => {
  it('parses open', () => {
    expect(parseTesseraUri('tessera://open?vault=My%20Vault&file=Folder%2FNote')).toEqual({ action: 'open', vault: 'My Vault', file: 'Folder/Note', path: undefined });
    expect(parseTesseraUri('tessera://open?path=a/b.md')).toMatchObject({ action: 'open', path: 'a/b.md' });
    expect(parseTesseraUri('tessera://open?vault=v')).toBeNull();
  });
  it('parses new, search and daily', () => {
    expect(parseTesseraUri('tessera://new?name=Idea&content=hello%20there&append=true')).toEqual({ action: 'new', vault: undefined, name: 'Idea', content: 'hello there', append: true, overwrite: false, silent: false });
    expect(parseTesseraUri('tessera://new?name=x')).toMatchObject({ append: false });
    expect(parseTesseraUri('tessera://new')).toBeNull();
    expect(parseTesseraUri('tessera://search?query=a%20b')).toMatchObject({ action: 'search', query: 'a b' });
    expect(parseTesseraUri('tessera://daily')).toEqual({ action: 'daily', vault: undefined });
    expect(parseTesseraUri('tessera://daily/?vault=v')).toEqual({ action: 'daily', vault: 'v' });
  });
  it('rejects unknown actions and schemes', () => {
    expect(parseTesseraUri('tessera://delete?file=a')).toBeNull();
    expect(parseTesseraUri('https://open?file=a')).toBeNull();
    expect(parseTesseraUri('javascript:alert(1)')).toBeNull();
    expect(parseTesseraUri('')).toBeNull();
  });
  it('builds open links that parse back', () => {
    const u = buildOpenUri('My Vault', 'Folder/My Note.md');
    expect(u).toBe('tessera://open?vault=My%20Vault&file=Folder%2FMy%20Note');
    expect(parseTesseraUri(u)).toMatchObject({ vault: 'My Vault', file: 'Folder/My Note' });
  });
});
