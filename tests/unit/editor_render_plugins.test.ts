import { describe, expect, it } from 'vitest';
import { createMarkdownIt } from '@/editor/render/markdown';
import type { RenderEnv } from '@/editor/render/env';
import { setTaskStatus } from '@/editor/render/plugins/tasks';

const md = createMarkdownIt({ breaks: false });

function render(src: string, env: RenderEnv = {}): string {
  return md.render(src, { resolveLink: (p: string) => p !== 'Missing', ...env });
}

describe('wikilinks', () => {
  it('renders plain, alias, heading and block links', () => {
    expect(render('[[Note]]')).toContain('<a class="internal-link" data-href="Note" href="Note">Note</a>');
    expect(render('[[Note|the alias]]')).toContain('data-href="Note" href="Note">the alias</a>');
    expect(render('[[Note#Heading]]')).toContain('data-href="Note#Heading" href="Note#Heading">Note &gt; Heading</a>');
    expect(render('[[#Local]]')).toContain('data-href="#Local" href="#Local">Local</a>');
    expect(render('[[Note#^abc]]')).toContain('data-href="Note#^abc"');
  });

  it('marks unresolved links', () => {
    expect(render('[[Missing]]')).toContain('class="internal-link is-unresolved"');
  });

  it('handles escaped pipes in tables', () => {
    const html = render('| a |\n| -- |\n| [[Note\\|alias]] |');
    expect(html).toContain('data-href="Note" href="Note">alias</a>');
  });

  it('ignores escaped and code wikilinks', () => {
    expect(render('\\[[Note]]')).not.toContain('internal-link');
    expect(render('`[[Note]]`')).toContain('<code>[[Note]]</code>');
  });

  it('treats non-URL Markdown links as internal links', () => {
    expect(render('[t](My%20note.md#H)')).toContain('class="internal-link" data-href="My note.md#H"');
    expect(render('[t](<My note.md>)')).toContain('data-href="My note.md"');
    expect(render('[t](https://example.com)')).toContain('class="external-link" target="_blank" rel="noopener noreferrer"');
  });

  it('does not linkify file names', () => {
    expect(render('see Note.md')).not.toContain('<a');
  });
});

describe('embeds', () => {
  it('renders block placeholders when alone on a line', () => {
    expect(render('![[Other note]]')).toBe('<div class="internal-embed is-block" data-src="Other note"></div>');
  });

  it('renders inline placeholders with sizes', () => {
    const html = render('see ![[img.png|640x480]] here');
    expect(html).toContain('<span class="internal-embed" data-src="img.png" data-alias="640x480"></span>');
  });

  it('sizes external images from the alt text', () => {
    expect(render('![cat|100x200](https://x.org/c.png)')).toContain('<img src="https://x.org/c.png" alt="cat" width="100" height="200">');
    expect(render('![250](https://x.org/c.png)')).toContain('width="250"');
  });

  it('turns local Markdown images into embeds', () => {
    expect(render('a ![x|100](pics/a%20b.png)')).toContain('data-src="pics/a b.png" data-alias="100"');
  });
});

describe('tags', () => {
  it('renders valid tags', () => {
    expect(render('#tag and #nested/child')).toContain('<a class="tag" href="#tag" data-tag="#tag">#tag</a>');
    expect(render('#nested/child')).toContain('data-tag="#nested/child"');
    expect(render('(#y1984)')).toContain('data-tag="#y1984"');
  });

  it('rejects numeric, glued, escaped and code tags', () => {
    expect(render('#1984')).not.toContain('class="tag"');
    expect(render('a#b')).not.toContain('class="tag"');
    expect(render('\\#tag')).not.toContain('class="tag"');
    expect(render('`#tag`')).not.toContain('class="tag"');
    expect(render('```\n#tag\n```')).not.toContain('class="tag"');
    expect(render('[#tag](https://x.org)')).not.toContain('class="tag"');
  });

  it('keeps headings separate from tags', () => {
    expect(render('# Title')).toContain('<h1');
    expect(render('#Title')).toContain('class="tag"');
  });
});

describe('highlight and comments', () => {
  it('renders highlights with colors', () => {
    expect(render('==hi==')).toContain('<mark>hi</mark>');
    expect(render('==\u{1F534}red==')).toContain('<mark class="md-hl-red" data-color="red">red</mark>');
    expect(render('`==no==`')).not.toContain('<mark>');
  });

  it('removes inline comments', () => {
    expect(render('a %%secret%% b')).toBe('<p>a  b</p>\n');
  });

  it('removes block comments and keeps text after the closer', () => {
    const html = render('before\n\n%%\nhidden\n\n# hidden heading\n%% after\n\nend');
    expect(html).not.toContain('hidden');
    expect(html).toContain('<p>after</p>');
    expect(html).toContain('<p>end</p>');
  });

  it('hides the rest of the note after an unclosed block comment', () => {
    expect(render('shown\n\n%%\nnot shown\n\nstill not')).toBe('<p>shown</p>\n');
  });

  it('keeps comment markers in code', () => {
    expect(render('`%%x%%`')).toContain('<code>%%x%%</code>');
  });
});

describe('math', () => {
  it('renders inline math placeholders', () => {
    expect(render('$x^2$ and more')).toContain('<span class="md-math" data-tex="x^2">x^2</span>');
  });

  it('skips prices and escaped dollars', () => {
    expect(render('costs $5 and $10')).not.toContain('md-math');
    expect(render('\\$x$')).not.toContain('md-math');
    expect(render('`$x$`')).not.toContain('md-math');
  });

  it('renders block math on separate lines and on one line', () => {
    expect(render('$$\na+b\n$$')).toContain('<div class="md-math md-math-block" data-tex="a+b">a+b</div>');
    expect(render('$$c+d$$')).toContain('md-math-block" data-tex="c+d"');
  });
});

describe('footnotes', () => {
  it('numbers references and collects definitions', () => {
    const html = render('A[^x] B[^2] C[^x] D^[inline *note*].\n\n[^2]: Second.\n[^x]: First\n  continued.');
    expect(html).toContain('<sup class="md-footnote-ref" data-footnote="1"><a href="#fn-1" id="fnref-1-0">1</a></sup>');
    expect(html).toContain('id="fnref-1-1"');
    expect(html).toContain('<section class="md-footnotes">');
    expect(html).toContain('<li id="fn-1" class="md-footnote"><p>First\ncontinued.');
    expect(html).toContain('<li id="fn-3" class="md-footnote"><p>inline <em>note</em>');
    expect(html.indexOf('fn-1"')).toBeLessThan(html.indexOf('fn-2"'));
    expect(html).toContain('href="#fnref-1-1"');
  });

  it('leaves references without definitions as text', () => {
    expect(render('A[^none]')).toContain('A[^none]');
  });
});

describe('callouts', () => {
  it('renders type, title, icon and fold state', () => {
    const html = render('> [!faq]- Why **so**?\n> Because.');
    expect(html).toContain('class="callout md-callout is-collapsible is-collapsed" data-callout="faq" data-callout-type="question" data-callout-fold="-"');
    expect(html).toContain('data-icon="circle-help"');
    expect(html).toContain('<div class="md-callout-title-inner">Why <strong>so</strong>?</div><span class="md-callout-fold"');
    expect(html).toContain('<div class="md-callout-content">\n<p>Because.</p>');
  });

  it('keeps unknown types as written and renders them as notes', () => {
    const html = render('> [!Custom]\n> x');
    expect(html).toContain('data-callout="custom" data-callout-type="note"');
    expect(html).toContain('md-callout-title-inner">Custom</div>');
  });

  it('supports nested callouts', () => {
    const html = render('> [!note] Outer\n> > [!tip]+ Inner\n> > text');
    expect(html.match(/class="callout md-callout/g)).toHaveLength(2);
    expect(html).toContain('data-callout-fold="+"');
    expect(html).not.toContain('<blockquote>');
  });

  it('leaves plain blockquotes alone', () => {
    expect(render('> quote')).toContain('<blockquote>');
  });
});

describe('tasks', () => {
  it('renders checkboxes with status and line', () => {
    const html = render('intro\n\n- [ ] open\n- [x] done\n- [?] custom', { lineOffset: 10 });
    expect(html).toContain('<ul class="contains-task-list">');
    expect(html).toContain('<li class="task-list-item" data-task=" " data-line="12"><input type="checkbox" class="task-list-item-checkbox" data-task=" ">open</li>');
    expect(html).toContain('<li class="task-list-item is-checked" data-task="x" data-line="13"><input type="checkbox" class="task-list-item-checkbox" data-task="x" checked>done</li>');
    expect(html).toContain('data-task="?" data-line="14"');
  });

  it('rewrites the status of one line', () => {
    expect(setTaskStatus('a\n- [ ] b\n  - [x] c', 1, 'x')).toBe('a\n- [x] b\n  - [x] c');
    expect(setTaskStatus('a\n- [ ] b\n  - [x] c', 2, ' ')).toBe('a\n- [ ] b\n  - [ ] c');
    expect(setTaskStatus('> - [ ] q', 0, 'x')).toBe('> - [x] q');
    expect(setTaskStatus('plain', 0, 'x')).toBe('plain');
  });
});

describe('block ids', () => {
  it('hides ids on paragraphs and list items', () => {
    expect(render('Some text ^para-1')).toBe('<p id="^para-1" data-block-id="para-1">Some text</p>\n');
    const html = render('- item ^li1\n- [ ] task ^li2');
    expect(html).toContain('<li id="^li1" data-block-id="li1">item</li>');
    expect(html).toContain('data-block-id="li2"');
    expect(html).not.toContain('^li2<');
  });

  it('attaches a standalone id to the previous block', () => {
    const html = render('| a |\n| -- |\n| b |\n\n^tbl');
    expect(html).toContain('<table id="^tbl" data-block-id="tbl">');
    expect(html).not.toContain('<p>');
  });
});

describe('frontmatter', () => {
  const src = '---\ntitle: Hi\ntags: [a, b]\nlink: "[[Other]]"\ndone: false\n---\nBody';

  it('renders a properties table when visible', () => {
    const html = render(src, { frontmatter: 'visible' });
    expect(html).toContain('<div class="md-properties">');
    expect(html).toContain('data-tag="#a"');
    expect(html).toContain('data-href="Other"');
    expect(html).toContain('<input type="checkbox" class="md-property-checkbox" disabled>');
    expect(html).toContain('<p>Body</p>');
    expect(html).not.toContain('<hr>');
  });

  it('renders nothing when hidden', () => {
    expect(render(src, { frontmatter: 'hidden' })).toBe('<p>Body</p>\n');
  });

  it('renders the YAML as code in source mode', () => {
    const html = render(src, { frontmatter: 'source' });
    expect(html).toContain('data-lang="yaml" data-frontmatter="source"');
    expect(html).toContain('title: Hi');
  });

  it('only applies at the start of the note', () => {
    expect(render('Body\n\n---\na: b\n---')).not.toContain('md-properties');
  });
});

describe('headings', () => {
  it('assigns deduplicated ids and raw text', () => {
    const html = render('# Intro\n## Intro\n## *Fancy* Title!');
    expect(html).toContain('<h1 data-heading="Intro" id="intro">');
    expect(html).toContain('<h2 data-heading="Intro" id="intro-1">');
    expect(html).toContain('data-heading="*Fancy* Title!" id="fancy-title"');
    expect(html).toContain('class="md-heading-collapse"');
    expect(html).toContain('<a class="md-heading-anchor" href="#intro"');
  });

  it('omits interactive parts when static', () => {
    const html = render('# Intro', { static: true });
    expect(html).not.toContain('md-heading-collapse');
    expect(html).not.toContain('md-heading-anchor');
  });
});

describe('code blocks', () => {
  it('renders a header with language and copy button', () => {
    const html = render('```js\nlet a = "<b>";\n```');
    expect(html).toContain('<div class="md-code-block" data-lang="js"><div class="md-code-header"><span class="md-code-lang">js</span><button type="button" class="md-copy-code"');
    expect(html).toContain('<code class="language-js">let a = &quot;&lt;b&gt;&quot;;</code>');
  });

  it('does not process syntax inside fences', () => {
    const html = render('```\n[[x]] #tag ==h== $m$ %%c%%\n```');
    expect(html).toContain('[[x]] #tag ==h== $m$ %%c%%');
  });
});

describe('line breaks', () => {
  it('follows the breaks option', () => {
    expect(createMarkdownIt({ breaks: true }).render('a\nb')).toContain('<br>');
    expect(render('a\nb')).not.toContain('<br>');
  });
});
