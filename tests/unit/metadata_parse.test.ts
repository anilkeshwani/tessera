import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '@/core/metadata/parse';
import { budgetMs } from '../timingBudget';

const tags = (t: string) => parseMarkdown(t).tags.map((x) => x.tag);
const links = (t: string) => parseMarkdown(t).links.map((l) => [l.path, l.subpath, l.display ?? null]);

describe('parseMarkdown: frontmatter', () => {
  it('parses YAML and records a yaml section', () => {
    const c = parseMarkdown('---\ntitle: Hello\ntags: [a, b]\n---\nBody #x\n');
    expect(c.frontmatter).toEqual({ title: 'Hello', tags: ['a', 'b'] });
    expect(c.frontmatterPos).toEqual({ start: 0, end: 33, line: 0 });
    expect(c.sections[0].type).toBe('yaml');
    expect(c.tags[0]).toEqual({ tag: '#x', pos: { start: 39, end: 41, line: 4 } });
  });

  it('tolerates invalid YAML', () => {
    const c = parseMarkdown('---\nfoo: [unclosed\n---\ntext [[A]]');
    expect(c.frontmatter).toBeUndefined();
    expect(c.frontmatterPos).toBeDefined();
    expect(c.links).toHaveLength(1);
  });

  it('collects quoted links in frontmatter values with the key', () => {
    const c = parseMarkdown('---\nup: "[[Parent#H|P]]"\nrel:\n  - "[[A]]"\n  - plain\n---\n');
    expect(c.links.map((l) => [l.path, l.subpath, l.frontmatterKey])).toEqual([['Parent', '#H', 'up'], ['A', '', 'rel']]);
    expect(c.links[0].pos).toEqual(c.frontmatterPos);
  });

  it('does not treat a horizontal rule later in the file as frontmatter', () => {
    expect(parseMarkdown('text\n---\nmore').frontmatter).toBeUndefined();
  });

  it('handles CRLF offsets', () => {
    const text = '---\r\na: 1\r\n---\r\n# Head\r\n#tag\r\n';
    const c = parseMarkdown(text);
    expect(c.frontmatter).toEqual({ a: 1 });
    expect(c.headings[0].heading).toBe('Head');
    const t = c.tags[0];
    expect(text.slice(t.pos.start, t.pos.end)).toBe('#tag');
    expect(t.pos.line).toBe(4);
  });
});

describe('parseMarkdown: links and embeds', () => {
  it('parses wikilink forms', () => {
    expect(links('[[a|b]] [[a#h]] [[a#^id]] [[#h]] [[Folder/N.md]]')).toEqual([
      ['a', '', 'b'], ['a', '#h', null], ['a', '#^id', null], ['', '#h', null], ['Folder/N.md', '', null],
    ]);
  });

  it('keeps original text and offsets', () => {
    const t = 'see ![[img.png|100]] and [[N#H|x]]';
    const c = parseMarkdown(t);
    expect(c.embeds[0]).toMatchObject({ path: 'img.png', display: '100', embed: true, original: '![[img.png|100]]' });
    expect(t.slice(c.embeds[0].pos.start, c.embeds[0].pos.end)).toBe('![[img.png|100]]');
    expect(t.slice(c.links[0].pos.start, c.links[0].pos.end)).toBe('[[N#H|x]]');
  });

  it('parses Markdown links to local files only', () => {
    const c = parseMarkdown('[t](My%20note.md#Sec) [u](<Other note.md>) [w](https://x.com/a.md) ![alt](pics/a.png) [m](mailto:x@y)');
    expect(c.links.map((l) => [l.path, l.subpath, l.display, l.markdown])).toEqual([
      ['My note.md', '#Sec', 't', true], ['Other note.md', '', 'u', true],
    ]);
    expect(c.embeds.map((l) => l.path)).toEqual(['pics/a.png']);
  });

  it('handles escaped pipes in tables', () => {
    const c = parseMarkdown('| a | b |\n| --- | --- |\n| [[Note\\|alias]] | x |');
    expect(c.links[0]).toMatchObject({ path: 'Note', display: 'alias' });
    expect(c.sections.map((s) => s.type)).toEqual(['table']);
  });

  it('ignores links in code, comments and math', () => {
    const t = '```\n[[A]] #t\n```\n`[[B]]` %%[[C]]%% $[[D]]$\n%%\n[[E]]\n#tag\n%%\n$$\n[[F]]\n$$\n[[G]]';
    expect(links(t).map((l) => l[0])).toEqual(['G']);
    expect(tags(t)).toEqual([]);
  });

  it('treats an unclosed inline comment as running to the next marker', () => {
    expect(links('a %% hidden\n[[X]]\nend %% [[Y]]').map((l) => l[0])).toEqual(['Y']);
  });

  it('does not treat prices as math', () => {
    expect(links('costs $5 and [[A]] or $10').map((l) => l[0])).toEqual(['A']);
  });
});

describe('parseMarkdown: tags', () => {
  it('finds valid tags only', () => {
    expect(tags('#a #b/c #1984 #y1984 x#no #ok-1_2 #日本 #🎉party (#paren) #trailing/')).toEqual([
      '#a', '#b/c', '#y1984', '#ok-1_2', '#日本', '#🎉party', '#trailing',
    ]);
  });

  it('ignores tags in URLs and link targets', () => {
    expect(tags('https://x.com/#frag [[N#head]] [t](n.md#h) ## not')).toEqual([]);
  });

  it('finds tags in headings and lists', () => {
    expect(tags('# Title #h\n- item #l\n> quote #q')).toEqual(['#h', '#l', '#q']);
  });
});

describe('parseMarkdown: headings and sections', () => {
  it('parses ATX and setext headings', () => {
    const c = parseMarkdown('# One #\nPara\ntwo lines\n===\nSub\n---\n####### no');
    expect(c.headings.map((h) => [h.heading, h.level])).toEqual([['One', 1], ['Para two lines', 1], ['Sub', 2]]);
    expect(c.sections.map((s) => s.type)).toEqual(['heading', 'heading', 'heading', 'paragraph']);
  });

  it('classifies sections', () => {
    const t = [
      'para', '', '> [!note] Title', '> body', '', '> quote', '', '- a', '- b', '', '  cont', '', '***', '',
      '```js', 'code', '```', '', '$$', 'x', '$$', '', '%%', 'c', '%%', '', '<div>', 'html', '</div>', '',
      '[^1]: note', '', 'p2', '', '    indented code', '', '| a |', '| - |',
    ].join('\n');
    expect(parseMarkdown(t).sections.map((s) => s.type)).toEqual([
      'paragraph', 'callout', 'blockquote', 'list', 'thematicBreak', 'code', 'math', 'comment', 'html',
      'footnoteDefinition', 'paragraph', 'code', 'table',
    ]);
  });

  it('records footnote definitions', () => {
    const c = parseMarkdown('x[^1]\n\n[^1]: Def [[L]]\n  more');
    expect(c.footnotes.map((f) => f.id)).toEqual(['1']);
    expect(c.links.map((l) => l.path)).toEqual(['L']);
    expect(c.footnotes[0].pos.line).toBe(2);
  });

  it('keeps code inside callouts opaque', () => {
    const c = parseMarkdown('> [!tip]\n> ```\n> #nope [[X]]\n> ```\n> #yes');
    expect(c.tags.map((t) => t.tag)).toEqual(['#yes']);
    expect(c.links).toEqual([]);
    expect(c.sections.map((s) => s.type)).toEqual(['callout']);
  });
});

describe('parseMarkdown: block ids', () => {
  it('attaches ids at the end of paragraphs', () => {
    const t = 'line one\nline two ^abc-1\n\nnext';
    const c = parseMarkdown(t);
    expect(Object.keys(c.blocks)).toEqual(['abc-1']);
    expect(t.slice(c.blocks['abc-1'].pos.start, c.blocks['abc-1'].pos.end)).toBe('line one\nline two ^abc-1');
    expect(c.sections[0].id).toBe('abc-1');
  });

  it('attaches an id on its own line to the previous block', () => {
    const t = '- a\n- b\n\n^list1\n\nafter';
    const c = parseMarkdown(t);
    expect(t.slice(c.blocks.list1.pos.start, c.blocks.list1.pos.end)).toBe('- a\n- b');
    expect(c.sections.find((s) => s.type === 'list')?.id).toBe('list1');
  });

  it('attaches ids to list items with their children', () => {
    const t = '- parent ^p\n  - child\n- other ^o';
    const c = parseMarkdown(t);
    expect(t.slice(c.blocks.p.pos.start, c.blocks.p.pos.end)).toBe('- parent ^p\n  - child');
    expect(t.slice(c.blocks.o.pos.start, c.blocks.o.pos.end)).toBe('- other ^o');
  });

  it('keeps the id casing as written', () => {
    expect(Object.keys(parseMarkdown('x ^AbC').blocks)).toEqual(['AbC']);
  });

  it('ignores carets inside words', () => {
    expect(parseMarkdown('x^abc').blocks).toEqual({});
  });
});

describe('parseMarkdown: tasks and counts', () => {
  it('parses tasks with custom statuses', () => {
    const c = parseMarkdown('- [ ] open\n- [x] done ^t1\n* [?] maybe\n1. [-] dropped\n- [] not\n> - [ ] quoted');
    expect(c.tasks.map((t) => [t.status, t.text])).toEqual([
      [' ', 'open'], ['x', 'done'], ['?', 'maybe'], ['-', 'dropped'], [' ', 'quoted'],
    ]);
    expect(c.blocks.t1).toBeDefined();
  });

  it('counts words and characters outside frontmatter', () => {
    const c = parseMarkdown('---\na: b\n---\nHello world, [[Some Note]].\n日本語');
    expect(c.wordCount).toBe(7);
    expect(c.charCount).toBe('Hello world, [[Some Note]].日本語'.length);
  });
});

describe('parseMarkdown: performance', () => {
  it('parses 10,000 notes of about 3 KB quickly', () => {
    const notes: string[] = [];
    const words = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt'.split(' ');
    for (let n = 0; n < 10000; n++) {
      let s = `---\ntags:\n  - project/alpha\n  - t${n % 50}\naliases: [Alias ${n}]\nrating: ${n % 5}\ncreated: 2024-01-02\nup: "[[Note ${n + 1}]]"\n---\n`;
      let k = n;
      while (s.length < 3000) {
        s += `## Heading ${k % 7}\n`;
        for (let p = 0; p < 3; p++) {
          for (let w = 0; w < 30; w++) s += words[(k = (k * 31 + 7) % 9973) % words.length] + ' ';
          s += `[[Note ${k % 10000}]] #tag${k % 20} and [link](Other%20${k}.md#x) ^b${k}\n\n`;
        }
        s += `- [ ] task ${k}\n- [x] done\n\n\`\`\`js\nconst a = '#no';\n\`\`\`\n\n`;
      }
      notes.push(s);
    }
    for (let i = 0; i < 300; i++) parseMarkdown(notes[i]);
    const t0 = performance.now();
    let total = 0;
    for (const n of notes) total += parseMarkdown(n).links.length;
    const ms = performance.now() - t0;
    console.log(`parseMarkdown: 10,000 notes (${(notes.reduce((a, b) => a + b.length, 0) / 1e6).toFixed(1)} MB) in ${ms.toFixed(0)} ms`);
    expect(total).toBeGreaterThan(10000);
    expect(ms).toBeLessThan(budgetMs(5000));
  });
});
