import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '@/core/metadata/parse';
import { SearchCore } from '@/core/search/core';
import { parseQuery, validateQuery } from '@/core/search/query';
import { toStructure } from '@/core/search/structure';

describe('linktype: parsing', () => {
  it('keeps the value whole, with quoted parts and wikilinks', () => {
    expect(parseQuery('linktype:supports')).toEqual({ type: 'linktype', back: false, value: 'supports' });
    expect(parseQuery('linktype:Supports:[[Folder/My Note|alias]] x')).toEqual({
      type: 'and',
      children: [{ type: 'linktype', back: false, value: 'Supports:[[Folder/My Note|alias]]' }, { type: 'term', value: 'x', phrase: false }],
    });
    expect(parseQuery('linktype:"Built On":"My Note"')).toEqual({ type: 'linktype', back: false, value: '"Built On":"My Note"' });
    expect(parseQuery('backlinktype:refutes')).toEqual({ type: 'linktype', back: true, value: 'refutes' });
  });

  it('negates and combines like other operators', () => {
    expect(parseQuery('-linktype:supports flour')).toEqual({
      type: 'and',
      children: [{ type: 'not', child: { type: 'linktype', back: false, value: 'supports' } }, { type: 'term', value: 'flour', phrase: false }],
    });
  });

  it('reports missing values', () => {
    expect(validateQuery('linktype:')).toMatch(/needs a link type/);
    expect(validateQuery('backlinktype:')).toMatch(/needs a link type/);
  });
});

const FILES: Record<string, string> = {
  'Claim.md': 'supports:: [[Café]]\nrefutes:: [[Other]]\nplain [[Plain]]',
  'Café.md': 'A cafe note',
  'Other.md': '---\nbuilt on: "[[Café]]"\n---\nbody',
  'Plain.md': 'just [[Café]]',
};

function core(): SearchCore {
  const c = new SearchCore();
  c.set(Object.entries(FILES).map(([path, text]) => ({ path, mtime: 1, ctime: 1, text })));
  c.setStructure(Object.entries(FILES).map(([path, text]) => ({ path, mtime: 1, structure: toStructure(parseMarkdown(text)) })));
  return c;
}

const paths = (c: SearchCore, q: string) => c.run(q).map((r) => r.path).sort();

describe('linktype: evaluation', () => {
  it('matches notes by outgoing link type, any type and negation', () => {
    const c = core();
    expect(paths(c, 'linktype:supports')).toEqual(['Claim.md']);
    expect(paths(c, 'linktype:SUPPORTS')).toEqual(['Claim.md']);
    expect(paths(c, 'linktype:*')).toEqual(['Claim.md', 'Other.md']);
    expect(paths(c, 'linktype:"built on"')).toEqual(['Other.md']);
    expect(paths(c, '-linktype:*')).toEqual(['Café.md', 'Plain.md']);
    expect(paths(c, 'linktype:missing')).toEqual([]);
  });

  it('narrows to a target, ignoring case and accents', () => {
    const c = core();
    expect(paths(c, 'linktype:supports:[[Café]]')).toEqual(['Claim.md']);
    expect(paths(c, 'linktype:supports:"cafe"')).toEqual(['Claim.md']);
    expect(paths(c, 'linktype:supports:[[Other]]')).toEqual([]);
    expect(paths(c, 'linktype:*:[[café]]')).toEqual(['Claim.md', 'Other.md']);
    expect(paths(c, 'linktype:SUPPORTS:[[Folder/Café|alias]]')).toEqual(['Claim.md']);
    expect(paths(c, 'linktype:supports:')).toEqual([]);
  });

  it('matches link targets with backlinktype: and follows deletes', () => {
    const c = core();
    expect(paths(c, 'backlinktype:supports')).toEqual(['Café.md']);
    expect(paths(c, 'backlinktype:*')).toEqual(['Café.md', 'Other.md']);
    c.delete(['Claim.md']);
    expect(paths(c, 'backlinktype:*')).toEqual(['Café.md']);
    expect(paths(c, 'backlinktype:supports')).toEqual([]);
  });

  it('finds a target scanned before a source whose structure was never sent', () => {
    const c = new SearchCore();
    c.set([
      { path: 'A.md', mtime: 1, ctime: 1, text: 'Target' },
      { path: 'B.md', mtime: 1, ctime: 1, text: 'supports:: [[A]]' },
    ]);
    expect(paths(c, 'backlinktype:supports')).toEqual(['A.md']);
  });
});
