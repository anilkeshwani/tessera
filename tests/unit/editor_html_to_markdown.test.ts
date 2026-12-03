// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { htmlToMarkdown as h } from '@/editor/logic/htmlToMarkdown';

describe('blocks and whitespace', () => {
  it('separates paragraphs and divs with one blank line', () => {
    expect(h('<p>one</p><p>two</p><div>three</div>')).toBe('one\n\ntwo\n\nthree');
  });
  it('never emits runs of three newlines', () => {
    expect(h('<p>a</p><p></p><p><br></p><div><div></div></div><p>b</p>')).toBe('a\n\nb');
  });
  it('collapses whitespace like a browser', () => {
    expect(h('<p>  a \n\t b   <b> c </b>  d </p>')).toBe('a b **c** d');
  });
  it('turns nbsp into a space', () => {
    expect(h('<p>a&nbsp;b&nbsp;&nbsp;c</p>')).toBe('a b c');
  });
  it('renders a single br as a hard break and a double br as a paragraph break', () => {
    expect(h('<p>a<br>b</p>')).toBe('a\\\nb');
    expect(h('<p>a<br><br>b</p>')).toBe('a\n\nb');
  });
  it('drops leading and trailing br', () => {
    expect(h('<p><br>a<br></p>')).toBe('a');
  });
  it('handles bare text and inline mixed with blocks', () => {
    expect(h('intro <b>x</b><p>para</p>tail')).toBe('intro **x**\n\npara\n\ntail');
  });
  it('ignores script, style, meta, head, title and comments', () => {
    const html =
      '<html><head><title>T</title><meta charset="utf-8"><style>p{color:red}</style></head><body><!--StartFragment--><script>alert(1)</script><p>keep</p><!--EndFragment--></body></html>';
    expect(h(html)).toBe('keep');
  });
  it('ignores hidden elements', () => {
    expect(h('<p>a</p><div style="display:none">x</div><p hidden>y</p>')).toBe('a');
  });
  it('returns an empty string for empty input', () => {
    expect(h('')).toBe('');
    expect(h('  <p> </p> ')).toBe('');
  });
  it('accepts an injected parser', () => {
    const parser = new DOMParser();
    expect(h('<p>x</p>', parser)).toBe('x');
  });
});

describe('headings', () => {
  it('maps h1 to h6', () => {
    for (let i = 1; i <= 6; i++) expect(h(`<h${i}>T</h${i}>`)).toBe(`${'#'.repeat(i)} T`);
  });
  it('does not bold heading text', () => {
    expect(h('<h2><b>Title</b></h2>')).toBe('## Title');
    expect(h('<h2><span style="font-weight:700">Title</span></h2>')).toBe('## Title');
  });
  it('keeps a heading on one line and skips empty headings', () => {
    expect(h('<h1>a<br>b</h1><h2> </h2>')).toBe('# a b');
  });
});

describe('inline formatting', () => {
  it('handles strong, b, em and i', () => {
    expect(h('<p><strong>a</strong> <b>b</b> <em>c</em> <i>d</i></p>')).toBe('**a** **b** *c* *d*');
  });
  it('handles strike, del, s and mark', () => {
    expect(h('<p><s>a</s> <del>b</del> <strike>c</strike> <mark>d</mark></p>')).toBe('~~a~~ ~~b~~ ~~c~~ ==d==');
  });
  it('reads bold, italic and strike from span styles (Google Docs)', () => {
    expect(h('<span style="font-weight:700">a</span>')).toBe('**a**');
    expect(h('<span style="font-weight:600">a</span>')).toBe('**a**');
    expect(h('<span style="font-weight: bold">a</span>')).toBe('**a**');
    expect(h('<span style="font-weight:400">a</span>')).toBe('a');
    expect(h('<span style="font-style:italic">a</span>')).toBe('*a*');
    expect(h('<span style="text-decoration:line-through">a</span>')).toBe('~~a~~');
    expect(h('<span style="font-weight:700;font-style:italic">a</span>')).toBe('***a***');
  });
  it('does not bold the Google Docs wrapper', () => {
    const html =
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234-abcd"><p dir="ltr"><span style="font-weight:700">Hi</span> there</p><p>Plain</p></b>';
    expect(h(html)).toBe('**Hi** there\n\nPlain');
  });
  it('does not double nested markers', () => {
    expect(h('<b><b>x</b></b>')).toBe('**x**');
    expect(h('<b><span style="font-weight:700">x</span></b>')).toBe('**x**');
  });
  it('drops empty formatting', () => {
    expect(h('<p>a<b></b>b</p>')).toBe('ab');
    expect(h('<p>a<b> </b>b</p>')).toBe('a b');
    expect(h('<p><em></em></p>')).toBe('');
  });
  it('keeps spaces outside emphasis markers', () => {
    expect(h('<b>foo </b>bar')).toBe('**foo** bar');
    expect(h('foo<b> bar</b>')).toBe('foo **bar**');
    expect(h('<i> x </i>')).toBe('*x*');
  });
  it('nests formatting', () => {
    expect(h('<b>a <i>b</i> c</b>')).toBe('**a *b* c**');
  });
});

describe('code', () => {
  it('renders inline code', () => {
    expect(h('<p>use <code>npm i</code> now</p>')).toBe('use `npm i` now');
  });
  it('picks a longer fence than any inner backtick run', () => {
    expect(h('<code>a`b</code>')).toBe('``a`b``');
    expect(h('<code>a``b</code>')).toBe('```a``b```');
    expect(h('<code>`x`</code>')).toBe('`` `x` ``');
  });
  it('does not escape inside code', () => {
    expect(h('<code>*a_b* [x](y)</code>')).toBe('`*a_b* [x](y)`');
  });
  it('renders pre as a fenced block verbatim', () => {
    expect(h('<pre>line 1\n  line 2\n\n\nline 5\n</pre>')).toBe('```\nline 1\n  line 2\n\n\nline 5\n```');
  });
  it('reads the language from pre, code or a GitHub wrapper', () => {
    expect(h('<pre><code class="language-ts">let a = 1;</code></pre>')).toBe('```ts\nlet a = 1;\n```');
    expect(h('<pre class="lang-py"><code>x = 1</code></pre>')).toBe('```py\nx = 1\n```');
    expect(h('<div class="highlight highlight-source-js"><pre>f()</pre></div>')).toBe('```js\nf()\n```');
  });
  it('lengthens the fence when the code contains fences', () => {
    expect(h('<pre>```\nx\n```</pre>')).toBe('````\n```\nx\n```\n````');
  });
  it('keeps markup characters and angle brackets verbatim in pre', () => {
    expect(h('<pre><code>&lt;div&gt; * _ #</code></pre>')).toBe('```\n<div> * _ #\n```');
  });
  it('turns br inside pre into newlines and nbsp into spaces', () => {
    expect(h('<pre>a<br>&nbsp;&nbsp;b</pre>')).toBe('```\na\n  b\n```');
  });
});

describe('links and images', () => {
  it('renders links', () => {
    expect(h('<a href="https://example.com/a">site</a>')).toBe('[site](https://example.com/a)');
  });
  it('renders a bare URL when the text equals the href', () => {
    expect(h('<a href="https://example.com/a_b">https://example.com/a_b</a>')).toBe('https://example.com/a_b');
    expect(h('<a href="mailto:me@example.com">me@example.com</a>')).toBe('me@example.com');
  });
  it('drops javascript: hrefs but keeps the text', () => {
    expect(h('<a href="javascript:alert(1)">click</a>')).toBe('click');
    expect(h('<a href=" JaVa\tScript:alert(1)">click</a>')).toBe('click');
  });
  it('keeps the text of anchors without href', () => {
    expect(h('<a name="x">anchor</a>')).toBe('anchor');
  });
  it('encodes spaces and parentheses in URLs', () => {
    expect(h('<a href="https://e.com/a b(c)">x</a>')).toBe('[x](https://e.com/a%20b%28c%29)');
  });
  it('moves edge whitespace out of link text', () => {
    expect(h('a<a href="https://e.com"> x </a>b')).toBe('a [x](https://e.com) b');
  });
  it('keeps formatting inside and outside links', () => {
    expect(h('<a href="https://e.com"><b>x</b></a>')).toBe('[**x**](https://e.com)');
    expect(h('<b><a href="https://e.com">x</a></b>')).toBe('**[x](https://e.com)**');
  });
  it('keeps a link that wraps block content', () => {
    expect(h('<a href="https://e.com"><div>Title</div><div>Sub</div></a>')).toBe('[Title Sub](https://e.com)');
  });
  it('renders images', () => {
    expect(h('<img src="https://e.com/a.png" alt="A [pic]">')).toBe('![A \\[pic\\]](https://e.com/a.png)');
    expect(h('<img src="a b.png">')).toBe('![](a%20b.png)');
  });
  it('drops images without a safe src', () => {
    expect(h('<img alt="x">')).toBe('');
    expect(h('<img src="javascript:x">')).toBe('');
  });
  it('renders a linked image', () => {
    expect(h('<a href="https://e.com"><img src="i.png" alt="i"></a>')).toBe('[![i](i.png)](https://e.com)');
  });
  it('drops links to unsafe data: URLs', () => {
    expect(h('<a href="data:text/html,x">x</a>')).toBe('x');
  });
});

describe('lists', () => {
  it('renders bullet lists', () => {
    expect(h('<ul><li>a</li><li>b</li></ul>')).toBe('- a\n- b');
  });
  it('renders ordered lists and honors start', () => {
    expect(h('<ol><li>a</li><li>b</li></ol>')).toBe('1. a\n2. b');
    expect(h('<ol start="5"><li>a</li><li>b</li></ol>')).toBe('5. a\n6. b');
  });
  it('indents nested bullets by 2 and nested ordered by 4', () => {
    expect(h('<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li></ul>')).toBe('- a\n  - b\n    - c');
    expect(h('<ol><li>a<ol><li>b</li></ol></li><li>c</li></ol>')).toBe('1. a\n    1. b\n2. c');
  });
  it('nests lists of the other type', () => {
    expect(h('<ol><li>a<ul><li>b</li></ul></li></ol>')).toBe('1. a\n    - b');
    expect(h('<ul><li>a<ol><li>b</li></ol></li></ul>')).toBe('- a\n  1. b');
  });
  it('accepts lists nested directly under the list (Google Docs)', () => {
    expect(h('<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>')).toBe('- a\n  - b\n- c');
  });
  it('unwraps paragraphs inside list items', () => {
    expect(h('<ul><li><p>a</p></li><li><p dir="ltr"><span>b</span></p></li></ul>')).toBe('- a\n- b');
  });
  it('indents continuation paragraphs and code in items', () => {
    expect(h('<ul><li><p>a</p><p>b</p></li></ul>')).toBe('- a\n\n  b');
    expect(h('<ul><li>a<pre>x\n\ny</pre></li></ul>')).toBe('- a\n\n  ```\n  x\n\n  y\n  ```');
  });
  it('renders task items', () => {
    expect(h('<ul><li><input type="checkbox"> todo</li><li><input type="checkbox" checked> done</li></ul>')).toBe(
      '- [ ] todo\n- [x] done',
    );
  });
  it('renders GitHub task list markup', () => {
    expect(
      h('<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked disabled> x</li></ul>'),
    ).toBe('- [x] x');
  });
  it('skips empty items and empty lists', () => {
    expect(h('<ul><li>a</li><li></li><li> </li></ul><ul></ul>')).toBe('- a');
  });
  it('separates a list from surrounding paragraphs', () => {
    expect(h('<p>before</p><ul><li>a</li></ul><p>after</p>')).toBe('before\n\n- a\n\nafter');
  });
});

describe('blockquotes and rules', () => {
  it('prefixes every line', () => {
    expect(h('<blockquote><p>a</p><p>b</p></blockquote>')).toBe('> a\n>\n> b');
  });
  it('nests blockquotes', () => {
    expect(h('<blockquote>a<blockquote>b</blockquote></blockquote>')).toBe('> a\n>\n> > b');
  });
  it('prefixes lists and code inside quotes', () => {
    expect(h('<blockquote><ul><li>a</li></ul><pre>x</pre></blockquote>')).toBe('> - a\n>\n> ```\n> x\n> ```');
  });
  it('skips empty blockquotes', () => {
    expect(h('<blockquote> </blockquote>')).toBe('');
  });
  it('renders hr', () => {
    expect(h('<p>a</p><hr><p>b</p>')).toBe('a\n\n---\n\nb');
  });
});

describe('tables', () => {
  it('renders thead and tbody as a GFM table', () => {
    const html =
      '<table><thead><tr><th>Name</th><th>Qty</th></tr></thead><tbody><tr><td>pear</td><td>10</td></tr></tbody></table>';
    expect(h(html)).toBe(['| Name | Qty |', '| ---- | --- |', '| pear | 10  |'].join('\n'));
  });
  it('uses the first row as header when there is no thead', () => {
    expect(h('<table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>')).toBe(
      ['| a   | b   |', '| --- | --- |', '| 1   | 2   |'].join('\n'),
    );
  });
  it('escapes pipes in cells', () => {
    expect(h('<table><tr><th>a|b</th></tr><tr><td>[[N|x]]</td></tr></table>')).toBe(
      ['| a\\|b     |', '| -------- |', '| [[N\\|x]] |'].join('\n'),
    );
  });
  it('reads alignment from align and text-align', () => {
    const out = h('<table><tr><th align="right">a</th><th style="text-align:center">b</th><th style="text-align: left">c</th></tr><tr><td>1</td><td>2</td><td>3</td></tr></table>');
    expect(out.split('\n')[1]).toBe('| --: | :-: | :-- |');
  });
  it('pads ragged rows and expands colspan', () => {
    const out = h('<table><tr><th colspan="2">a</th><th>c</th></tr><tr><td>1</td></tr></table>');
    expect(out.split('\n')).toEqual(['| a   |     | c   |', '| --- | --- | --- |', '| 1   |     |     |']);
  });
  it('keeps formatting and uses br for line breaks in cells', () => {
    const out = h('<table><tr><th>h</th></tr><tr><td><b>x</b><br>y</td></tr></table>');
    expect(out.split('\n')[2]).toBe('| **x**<br>y |');
  });
  it('is separated from neighbors by blank lines', () => {
    expect(h('<p>a</p><table><tr><th>h</th></tr></table><p>b</p>')).toBe('a\n\n| h   |\n| --- |\n\nb');
  });
  it('skips empty tables', () => {
    expect(h('<table></table>')).toBe('');
  });
});

describe('escaping', () => {
  it('escapes block markers at line start', () => {
    expect(h('<p># not a heading</p>')).toBe('\\# not a heading');
    expect(h('<p>- not a list</p>')).toBe('\\- not a list');
    expect(h('<p>+ not a list</p>')).toBe('\\+ not a list');
    expect(h('<p>1. not a list</p>')).toBe('1\\. not a list');
    expect(h('<p>2) not a list</p>')).toBe('2\\) not a list');
    expect(h('<p>&gt; not a quote</p>')).toBe('\\> not a quote');
    expect(h('<p>---</p>')).toBe('\\---');
  });
  it('escapes line-start markers after a br', () => {
    expect(h('<p>a<br># b</p>')).toBe('a\\\n\\# b');
  });
  it('leaves markers alone mid-line', () => {
    expect(h('<p>a # b - c + d 1. e > f</p>')).toBe('a # b - c + d 1. e > f');
    expect(h('<p>-5 and +1 and #tag and 1.5</p>')).toBe('-5 and +1 and #tag and 1.5');
  });
  it('escapes asterisks and backticks', () => {
    expect(h('<p>2 * 3 and `x`</p>')).toBe('2 \\* 3 and \\`x\\`');
  });
  it('escapes underscores at word edges but not inside words', () => {
    expect(h('<p>snake_case and _lead and trail_ and __init__</p>')).toBe('snake_case and \\_lead and trail\\_ and \\_\\_init\\_\\_');
  });
  it('escapes backslashes only before punctuation', () => {
    expect(h('<p>C:\\Users\\me and \\* and a\\</p>')).toBe('C:\\Users\\me and \\\\\\* and a\\\\');
  });
  it('escapes brackets only where they would form a link', () => {
    expect(h('<p>[x](y) and [a][b]</p>')).toBe('\\[x\\](y) and \\[a\\][b]');
    expect(h('<p>see [1] and [[Note]] and [ ] done</p>')).toBe('see [1] and [[Note]] and [ ] done');
  });
  it('escapes all brackets inside link text', () => {
    expect(h('<a href="https://e.com">a [b] c</a>')).toBe('[a \\[b\\] c](https://e.com)');
  });
  it('escapes html-like text and entities', () => {
    expect(h('<p>&lt;div&gt; and 1 &lt; 2 and &amp;amp; and AT&amp;T</p>')).toBe('\\<div> and 1 < 2 and \\&amp; and AT&T');
  });
  it('escapes strike and highlight runs but not single characters', () => {
    expect(h('<p>~~x~~ ==y== a~b a=b</p>')).toBe('\\~\\~x\\~\\~ \\=\\=y\\=\\= a~b a=b');
  });
  it('does not over-escape ordinary punctuation', () => {
    expect(h('<p>Hello, world! (yes) "quotes" it\'s a.b/c: 50% $5 @me ^ ? ; { }</p>')).toBe(
      'Hello, world! (yes) "quotes" it\'s a.b/c: 50% $5 @me ^ ? ; { }',
    );
  });
});

describe('pasted sources', () => {
  it('converts a Google Docs list paste', () => {
    const html =
      '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-9"><ul style="margin-top:0"><li dir="ltr"><p dir="ltr"><span style="font-weight:700">One</span></p></li><li dir="ltr"><p dir="ltr"><span>Two</span></p></li></ul></b>';
    expect(h(html)).toBe('- **One**\n- Two');
  });
  it('converts a Word-style paragraph with empty o:p and mso-list bullets', () => {
    const html =
      '<p class="MsoNormal">Hello <b>world</b><o:p></o:p></p><p class="MsoListParagraph"><span style="mso-list:Ignore">&middot;</span>Item</p>';
    expect(h(html)).toBe('Hello **world**\n\nItem');
  });
  it('converts a Notion-like paste', () => {
    const html = '<div data-block-id="1"><h2>Plan</h2></div><div><p>Do <code>x</code></p></div>';
    expect(h(html)).toBe('## Plan\n\nDo `x`');
  });
  it('converts GitHub-rendered Markdown', () => {
    const html =
      '<h2 dir="auto">Install</h2><p dir="auto">Run:</p><div class="highlight highlight-source-shell"><pre>npm i tessera</pre><clipboard-copy><svg></svg></clipboard-copy></div>';
    expect(h(html)).toBe('## Install\n\nRun:\n\n```shell\nnpm i tessera\n```');
  });
});
