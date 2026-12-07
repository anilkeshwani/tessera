import { describe, expect, it, vi } from 'vitest';
import { isSafeVaultPath, parseTesseraUri } from '@/features/workflow/uri/parseUri';
import { openExternalUrl } from '@/core/urls';

describe('obsidian:// parsing', () => {
  it('parses open with vault and file', () => {
    expect(parseTesseraUri('obsidian://open?vault=My%20Vault&file=Folder%2FNote')).toEqual({
      action: 'open', vault: 'My Vault', file: 'Folder/Note', path: undefined,
    });
  });

  it('keeps encoded heading and block fragments in file', () => {
    expect(parseTesseraUri('obsidian://open?vault=v&file=Note%23Heading%20one')).toMatchObject({ file: 'Note#Heading one' });
    expect(parseTesseraUri('obsidian://open?vault=v&file=Note%23%5Eabc123')).toMatchObject({ file: 'Note#^abc123' });
  });

  it('appends a raw URL fragment to file', () => {
    expect(parseTesseraUri('obsidian://open?vault=v&file=Note#Some%20heading')).toMatchObject({ file: 'Note#Some heading' });
  });

  it('parses the vault shorthand', () => {
    expect(parseTesseraUri('obsidian://vault/My%20Vault/Folder/A%20note.md')).toEqual({
      action: 'open', vault: 'My Vault', path: 'Folder/A note.md',
    });
  });

  it('decodes plus signs and unicode', () => {
    expect(parseTesseraUri('obsidian://search?query=a+b%20%C3%A9')).toEqual({ action: 'search', vault: undefined, query: 'a b é' });
  });

  it('parses new with every flag', () => {
    expect(parseTesseraUri('obsidian://new?vault=v&file=Inbox%2FIdea&content=hi&append&overwrite=true&silent=1')).toEqual({
      action: 'new', vault: 'v', name: 'Idea', folder: 'Inbox', content: 'hi', append: true, overwrite: true, silent: true,
    });
    expect(parseTesseraUri('obsidian://new?name=Idea')).toMatchObject({ name: 'Idea', append: false, overwrite: false, silent: false });
  });

  it('parses daily and is case-insensitive on scheme and action', () => {
    expect(parseTesseraUri('OBSIDIAN://Daily?vault=v')).toEqual({ action: 'daily', vault: 'v' });
  });

  it('still parses tessera:// links', () => {
    expect(parseTesseraUri('tessera://open?vault=v&file=Note')).toMatchObject({ action: 'open', file: 'Note' });
  });

  it('rejects unknown actions, other schemes and missing parameters', () => {
    expect(parseTesseraUri('obsidian://hook-get-address')).toBeNull();
    expect(parseTesseraUri('obsidian://open/extra?file=a')).toBeNull();
    expect(parseTesseraUri('https://open?file=a')).toBeNull();
    expect(parseTesseraUri('obsidian://open?vault=v')).toBeNull();
    expect(parseTesseraUri('obsidian://new?vault=v')).toBeNull();
    expect(parseTesseraUri('tessera://new?file=.obsidian/x&content=a&silent')).toBeNull();
    expect(parseTesseraUri('tessera://open?path=%23/../../x')).toBeNull();
    expect(parseTesseraUri('tessera://new?file=a%E2%80%AEdm.txt&content=a')).toBeNull();
    expect(parseTesseraUri('tessera://new?file=In%E2%80%8Bbox/x&content=a')).toBeNull();
    expect(parseTesseraUri('tessera://new?file=a%C2%85b&content=a')).toBeNull();
    expect(parseTesseraUri('tessera://new?file=%F0%9F%91%A9%E2%80%8D%F0%9F%92%BB&content=a')).not.toBeNull();
    expect(parseTesseraUri('tessera://new?file=Inbox/.git/x&content=a')).toBeNull();
    expect(parseTesseraUri('tessera://new?name=.tessera&content=a')).toBeNull();
    expect(parseTesseraUri('obsidian://vault/')).toBeNull();
  });

  it('rejects traversal and absolute paths', () => {
    for (const url of [
      'obsidian://open?vault=v&file=..%2Fsecret',
      'obsidian://open?vault=v&file=a%2F..%2F..%2Fb',
      'obsidian://open?vault=v&path=%2Fetc%2Fpasswd',
      'obsidian://open?vault=v&path=C%3A%5CUsers%5Cx',
      'obsidian://open?vault=v&file=a%5C..%5Cb',
      'obsidian://open?vault=v&file=a%00b',
      'obsidian://vault/v/../../etc/passwd',
      'obsidian://vault/v/%2E%2E/x',
      'obsidian://new?vault=v&file=..%2Fx&content=y',
      'obsidian://new?vault=v&name=a%2Fb',
    ]) expect(parseTesseraUri(url), url).toBeNull();
  });

  it('rejects malformed percent encoding in the path', () => {
    expect(parseTesseraUri('obsidian://vault/v/%E0%A4%A')).toBeNull();
  });

  it('isSafeVaultPath', () => {
    expect(isSafeVaultPath('a/b c.md')).toBe(true);
    expect(isSafeVaultPath('a/./b')).toBe(false);
    expect(isSafeVaultPath('')).toBe(false);
  });
});

describe('openExternalUrl with app links', () => {
  it('dispatches obsidian:// links to the app instead of opening a window', () => {
    const win = new EventTarget() as unknown as Window & { open: ReturnType<typeof vi.fn> };
    win.open = vi.fn();
    const seen: string[] = [];
    win.addEventListener('tessera:open-uri', (e) => seen.push((e as CustomEvent).detail.url));
    expect(openExternalUrl(' obsidian://open?file=a ', win)).toBe(true);
    expect(seen).toEqual(['obsidian://open?file=a']);
    expect(win.open).not.toHaveBeenCalled();
    expect(openExternalUrl('file:///etc/passwd', win)).toBe(false);
  });
});
