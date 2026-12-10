import { describe, expect, it } from 'vitest';
import { editLibraryFile, escapeLibraryXml, isLibraryPath, libraryEntryCount, libraryPath, MAX_LIBRARY_ENTRIES, parseLibraryFile, SCRATCHPAD_PATH, serializeLibraryFile } from '@/features/diagrams/libraries';
import type { LibraryEntry } from '@/features/diagrams/protocol';

const shape: LibraryEntry = {
  id: 'shape-1',
  title: 'Tea & <cake> "special"',
  xml: '<mxGraphModel><root><mxCell id="0" value="A &amp; B"/></root></mxGraphModel>',
  width: 100,
  height: 40,
  tags: 'demo',
};

describe('draw.io library files', () => {
  it('writes XML text containing stock JSON with plain model entries', () => {
    const result = serializeLibraryFile([shape]);
    expect(result).toMatch(/^<mxlibrary>\[/);
    expect(result).toContain('&lt;mxGraphModel&gt;');
    expect(result).toContain('&amp;amp;');
    expect(escapeLibraryXml('<x & y>')).toBe('&lt;x &amp; y&gt;');
    expect(parseLibraryFile(result)).toEqual([{ xml: shape.xml, w: 100, h: 40, title: shape.title }]);
  });

  it('accepts stock image entries and leaves cell decoding to the frame', () => {
    const entries = [
      { xml: 'compressed', w: 20, h: 40 },
      { data: 'data:image/png;base64,AAAA', w: 16, h: 16, title: 'Pic' },
    ];
    expect(parseLibraryFile(`\uFEFF <mxlibrary><![CDATA[${JSON.stringify(entries)}]]></mxlibrary>\n`)).toEqual(entries);
    expect(parseLibraryFile(String.raw`<mxlibrary>[{"title":"&lt; &gt; &amp; \&quot; &apos; &#65; &#x42;"}]</mxlibrary>`))
      .toEqual([{ title: `< > & " ' A B` }]);
  });

  it('rejects other XML and oversized writes and caps imports', () => {
    expect(() => parseLibraryFile('<mxfile>[]</mxfile>')).toThrow();
    expect(() => parseLibraryFile('<mxlibrary>{}</mxlibrary>')).toThrow();
    expect(() => parseLibraryFile('<mxlibrary><script/></mxlibrary>')).toThrow();
    expect(() => parseLibraryFile(`<mxlibrary>["${'é'.repeat(11 * 1024 * 1024)}"]</mxlibrary>`)).toThrow('20 MB');
    const oversized = Array(MAX_LIBRARY_ENTRIES + 1).fill(shape);
    expect(() => serializeLibraryFile(oversized)).toThrow('1,000');
    expect(parseLibraryFile(`<mxlibrary>${JSON.stringify(oversized.map(() => ({})))}</mxlibrary>`)).toHaveLength(MAX_LIBRARY_ENTRIES);
  });
});

describe('library entry counts', () => {
  it('counts every entry, also past the 1,000 the panel shows', () => {
    const many = '<mxlibrary>' + JSON.stringify(Array.from({ length: MAX_LIBRARY_ENTRIES + 5 }, () => ({ xml: 'x', w: 1, h: 1 }))) + '</mxlibrary>';
    expect(parseLibraryFile(many)).toHaveLength(MAX_LIBRARY_ENTRIES);
    expect(libraryEntryCount(many)).toBe(MAX_LIBRARY_ENTRIES + 5);
    expect(parseLibraryFile(many, true)).toHaveLength(MAX_LIBRARY_ENTRIES + 5);
  });
});

describe('library edits', () => {
  it('keeps entries the panel would rewrite and removes by index', () => {
    const remote = { xml: '<mxGraphModel/>', w: 10, h: 10, title: 'Remote', style: 'image=https://example.org/a.png', extra: 'kept' };
    const text = '<mxlibrary>' + escapeLibraryXml(JSON.stringify([remote, { xml: 'gone', w: 1, h: 1 }])) + '</mxlibrary>';
    const next = parseLibraryFile(editLibraryFile(text, [1], [shape]), true);
    expect(next[0]).toEqual(remote);
    expect(next).toHaveLength(2);
    expect((next[1] as { title: string }).title).toBe(shape.title);
  });
});

describe('library paths', () => {
  it('creates vault-relative names and keeps stock extensions', () => {
    expect(libraryPath('', ' Symbols ')).toBe('Symbols.drawiolib');
    expect(libraryPath('Diagrams/Library', 'Symbols.XML')).toBe('Diagrams/Library/Symbols.XML');
    expect(isLibraryPath(SCRATCHPAD_PATH)).toBe(true);
    expect(isLibraryPath('Symbols.drawio')).toBe(false);
  });

  it('rejects absolute paths and traversal', () => {
    for (const path of ['/shapes.xml', 'a/../shapes.xml', 'a/./shapes.xml', 'a\\shapes.xml', 'file:shapes.xml']) {
      expect(isLibraryPath(path)).toBe(false);
    }
    expect(() => libraryPath('..', 'Symbols')).toThrow();
    expect(() => libraryPath('', '../Symbols')).toThrow();
    expect(() => libraryPath('', 'a\\Symbols')).toThrow();
  });
});
