import { describe, expect, it } from 'vitest';
import { convertLinks } from '@/features/workflow/importexport/convertLinks';
import { buildHtmlDocument } from '@/features/workflow/importexport/htmlDocument';
import { planImport } from '@/features/workflow/importexport/importPlan';
import { crc32, zipStore } from '@/features/workflow/importexport/zip';

const enc = (s: string) => new TextEncoder().encode(s);

describe('crc32 and zip', () => {
  it('matches known vectors', () => {
    expect(crc32(enc('123456789'))).toBe(0xcbf43926);
    expect(crc32(enc(''))).toBe(0);
    expect(crc32(enc('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });
  it('writes a readable archive', () => {
    const files = [
      { name: 'a.txt', data: enc('hello'), mtime: new Date(2026, 0, 2, 3, 4, 6) },
      { name: 'dir/é.md', data: enc('# Title\n') },
      { name: 'empty.bin', data: new Uint8Array(0) },
    ];
    const zip = zipStore(files);
    const v = new DataView(zip.buffer);
    const eocd = zip.length - 22;
    expect(v.getUint32(eocd, true)).toBe(0x06054b50);
    expect(v.getUint16(eocd + 10, true)).toBe(3);
    let p = v.getUint32(eocd + 16, true);
    const dec = new TextDecoder();
    const seen: { name: string; body: string; crc: number }[] = [];
    for (let i = 0; i < 3; i++) {
      expect(v.getUint32(p, true)).toBe(0x02014b50);
      const crc = v.getUint32(p + 16, true);
      const size = v.getUint32(p + 24, true);
      const nameLen = v.getUint16(p + 28, true);
      const lho = v.getUint32(p + 42, true);
      const name = dec.decode(zip.subarray(p + 46, p + 46 + nameLen));
      expect(v.getUint32(lho, true)).toBe(0x04034b50);
      const dataStart = lho + 30 + v.getUint16(lho + 26, true) + v.getUint16(lho + 28, true);
      seen.push({ name, body: dec.decode(zip.subarray(dataStart, dataStart + size)), crc });
      p += 46 + nameLen;
    }
    expect(seen.map((s) => s.name)).toEqual(['a.txt', 'dir/é.md', 'empty.bin']);
    expect(seen[0].body).toBe('hello');
    expect(seen[0].crc).toBe(crc32(enc('hello')));
    expect(seen[1].body).toBe('# Title\n');
    expect(v.getUint16(6, true)).toBe(0x0800);
  });
  it('writes an empty archive', () => {
    expect(zipStore([]).length).toBe(22);
  });
});

describe('convertLinks', () => {
  it('converts Markdown links to wikilinks', () => {
    const r = convertLinks('See [My note](My%20note.md) and [alias](Folder/Other.md#Head) and ![pic](img/a%20b.png).', { direction: 'md-to-wiki' });
    expect(r.text).toBe('See [[My note]] and [[Folder/Other#Head|alias]] and ![[img/a b.png|pic]].');
    expect(r.count).toBe(3);
  });
  it('leaves external links and bare anchors', () => {
    const src = '[a](https://x.org) [b](mailto:a@b.c) [c](#top) [d](<https://x.org/a b>)';
    expect(convertLinks(src, { direction: 'md-to-wiki' })).toEqual({ text: src, count: 0 });
  });
  it('converts wikilinks to Markdown links', () => {
    const r = convertLinks('[[My note]] [[Folder/Other#Head|alias]] ![[a b.png]] [[#Local]]', { direction: 'wiki-to-md' });
    expect(r.text).toBe('[My note](My%20note.md) [alias](Folder/Other.md#Head) ![a b.png](a%20b.png) [Local](#Local)');
    expect(r.count).toBe(4);
  });
  it('uses the resolver for full paths', () => {
    const r = convertLinks('[[Note]]', { direction: 'wiki-to-md', resolve: (lp) => (lp === 'Note' ? 'Deep/Dir/Note.md' : null) });
    expect(r.text).toBe('[Note](Deep/Dir/Note.md)');
  });
  it('skips frontmatter, fences and inline code', () => {
    const src = '---\nlink: "[[A]]"\n---\n[[B]]\n```\n[[C]]\n```\n`[[D]]` [[E]]\n';
    expect(convertLinks(src, { direction: 'wiki-to-md' }).text).toBe('---\nlink: "[[A]]"\n---\n[B](B.md)\n```\n[[C]]\n```\n`[[D]]` [E](E.md)\n');
  });
  it('round-trips simple notes', () => {
    const src = 'a [[Note One#H|x]] b';
    const md = convertLinks(src, { direction: 'wiki-to-md' }).text;
    expect(convertLinks(md, { direction: 'md-to-wiki' }).text).toBe(src);
  });
});

describe('planImport', () => {
  it('keeps folders and resolves collisions', () => {
    const taken = new Set(['Inbox/Docs/a.md']);
    const { planned, skipped } = planImport(
      [{ relativePath: 'Docs/a.md' }, { relativePath: 'Docs/a.md' }, { relativePath: 'Docs/img/p.png' }, { relativePath: 'Docs/.git/config' }, { relativePath: '.DS_Store' }],
      'Inbox',
      (p) => taken.has(p),
    );
    expect(planned.map((p) => p.target)).toEqual(['Inbox/Docs/a 1.md', 'Inbox/Docs/a 2.md', 'Inbox/Docs/img/p.png']);
    expect(skipped).toBe(2);
  });
  it('imports into the vault root', () => {
    expect(planImport([{ relativePath: 'x/y.md' }], '', () => false).planned[0].target).toBe('x/y.md');
  });
});

describe('buildHtmlDocument', () => {
  it('inlines variables and escapes the title', () => {
    const html = buildHtmlDocument({ title: 'A <b> & "c"', bodyHtml: '<p>x</p>', variables: { '--bg-primary': '#fff', 'bad name': 'x', '--evil': 'red;}</style><script>' } });
    expect(html).toContain('<title>A &lt;b&gt; &amp; &quot;c&quot;</title>');
    expect(html).toContain('--bg-primary:#fff');
    expect(html).not.toContain('bad name');
    expect(html).not.toContain('</style><script>');
    expect(html).toContain('<p>x</p>');
  });
});
