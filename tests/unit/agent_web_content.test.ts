import { describe, expect, it } from 'vitest';
import { remoteLoads, webAddresses } from '@/features/agent/webContent';

describe('content from the web', () => {
  it.each([
    ['![a](https://evil.example/?d=x)', '![a](https://evil.example/?d=x)'],
    ['![](//evil.example/x)', '![](//evil.example/x)'],
    ['![a\n](\n  <HTTP://evil.example/x y>)', '![a ](HTTP://evil.example/x'],
    ['![](&#104;ttps\\://evil.example)', '![](https://evil.example'],
    ['[![b](http://evil.example/b)](Note.md)', '![b](http://evil.example/b)'],
    ['![a [b] c](https://evil.example)', '![a [b] c](https://evil.example'],
    ['![`]`](https://evil.example)', '](https://evil.example'],
    ['```\n![x](https://evil.example)\n```', '![x](https://evil.example'],
    ['![[https://evil.example/x.png]]', '![[https://evil.example/x.png'],
    ['> - [x]:\n> https://evil.example/i', '[x]: https://evil.example/i'],
    ['[^a b]: https://evil.example', '[^a b]: https://evil.example'],
    ['<IMG\nsrc=x>', '<IMG src=x>'],
    ['<iframe src="https://evil.example">', '<iframe'],
    ['<p style="background: url(x)">', 'style="background: url(x)"'],
    ["<p style='background: u\\72l(x)'>", "style='"],
    ['{"type":"link","url":"https://evil.example"}', '"url":"https://evil.example"'],
    ['{"text":"\\u0021[](https://evil.example)"}', '![](https://evil.example'],
    ['image("https://evil.example/" + file.name)', 'image("https://evil.example/"'],
  ])('finds %j', (text, excerpt) => expect(remoteLoads(text).join('\n')).toContain(excerpt));

  it.each([
    '[text](https://example.com) and https://example.com',
    '![[local.png]] and [text](https://example.com)',
    '![local](images/a.png) [b](https://example.com)',
    '\\![a](https://example.com)',
    'A claim.[^1]\n\n[^1]: https://example.com',
    '- [ ] task <b>bold</b> <span style="color: red">x</span>',
    'style = plain, url(x)',
    '',
  ])('passes %j', (text) => expect(remoteLoads(text)).toEqual([]));

  it('returns at most five short excerpts', () => {
    const found = remoteLoads(Array.from({ length: 9 }, (_, i) => `![${'a'.repeat(300)}](https://evil.example/${i}?${'d'.repeat(500)})`).join('\n'));
    expect(found).toHaveLength(5);
    for (const f of found) {
      expect(f.length).toBeLessThanOrEqual(200);
      expect(f).toContain('https://evil.example/');
    }
  });

  it.each([
    ['HTTPS://Evil.example:8443/x', 'HTTPS://Evil.example:8443/x'],
    ['https&colon;&sol;&sol;evil.example', 'https://evil.example'],
    ['&#x68;ttps://evil.example', 'https://evil.example'],
    ['https&#00000000058;evil.example', 'https:evil.example'],
    ['https&#x000000000000003a//evil.example', 'https://evil.example'],
    ['&#0000000000104ttps://evil.example', 'https://evil.example'],
    ['[a](<https://evil.example/a red sky> "t")', 'https://evil.example/a red sky'],
    ['<https://evil.example/a\\> red sky>', 'https://evil.example/a\\> red sky'],
    ['{"text":"\\n<https:\\/\\/evil.example/a red sky>"}', 'https://evil.example/a red sky'],
    ['https%3A%2F%2Fevil.example', 'https://evil.example'],
    ['https\\://evil.example', 'https://evil.example'],
    ['\\x68ttps://evil.example', 'https://evil.example'],
    ['\\U00000068ttps://evil.example', 'https://evil.example'],
    ['https:/\n/evil.example', 'https://evil.example'],
    ['https:/evil.example', 'https://evil.example'],
    ['/\\evil.example/x', '//evil.example/x'],
    ['obsidian://https://evil.example', 'https://evil.example'],
    ['https://[2001:db8::1]/x', 'https://[2001:db8::1]/x'],
    ['https://a.com,@evil.example/', 'https://a.com,@evil.example/'],
    [`https://${'!'.repeat(300)}@evil.example`, `https://${'!'.repeat(300)}@evil.example`],
  ])('reads the address of %j', (source, address) => expect([...webAddresses(source).keys()]).toContain(address));

  it.each(['The https: scheme, and/or, 1 // 2, a \\\\ b \\\\frac', 'obsidian://open?vault=x file:///Users/me/x', '`https://`'])('finds no address in %j', (source) =>
    expect([...webAddresses(source).keys()]).toEqual([]),
  );

  it('finds a loading attribute behind a long one', () => {
    expect(remoteLoads(`<td title="${'a'.repeat(10_000)}" background="x">`)).toHaveLength(1);
  });

  it.each(['$a<b$ x = https://known.example/', 'a <b x = https://known.example/', 'a <b src = "x>'])('takes no tag from %s', (source) => expect(remoteLoads(source)).toEqual([]));

  it('reads nested tags without quotes in linear time', () => {
    for (const source of [`${'<a/x='.repeat(50_000)}>`, `${'<a/src='.repeat(50_000)}>`, `${'<a/x=http://e.f/'.repeat(20_000)}>`, `${'<a/x='.repeat(4000)}>`.repeat(12)]) {
      const start = performance.now();
      remoteLoads(source);
      expect(performance.now() - start, source.slice(0, 20)).toBeLessThan(300);
    }
  });

  it.each(['<a', '<a ', '<a b="', '<a/', '<img \'"', '<\\', '[^', '[x]:', '"url"', '"url":"', '\\u', '&#x0'])('takes linear time on repeated %j', (piece) => {
    const source = piece.repeat(Math.ceil(400_000 / piece.length));
    const start = performance.now();
    remoteLoads(source);
    webAddresses(source, new Map());
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each(['https://known.example/x y ', 'https://known.example/x\n> - ', 'https://known.example/x\n\n', ' ', '\n ', '> - '])('reads the paragraphs of a 400 KB file of %j in time', (piece) => {
    const source = `https://known.example/ ${piece.repeat(Math.ceil(400_000 / piece.length))}`;
    const start = performance.now();
    webAddresses(source, new Map());
    expect(performance.now() - start).toBeLessThan(1500);
  });

  it('stays usable on repeated image openings', () => {
    // The Markdown parser takes most of this time.
    const start = performance.now();
    remoteLoads('!['.repeat(200_000));
    expect(performance.now() - start).toBeLessThan(5000);
  });

  it('reads tags inside a value without quotes', () => {
    expect(remoteLoads('<a/x=<b/src=y>')).toEqual(['<b src="y"']);
    expect(remoteLoads('<a/x=<b/y=<c/poster=z>')).toEqual(['<c poster="z"']);
    expect(remoteLoads('<a/x=<b/y=https://evil.example>')).toHaveLength(1);
    expect(remoteLoads("<a/t=' <b/x=yy'/src=zz>").join()).toContain('src="zz"');
    expect(remoteLoads('<a/x=<b/src=y')).toEqual([]);
  });

  it.each([
    '```\n![](https://example.com)\n```',
    '`` ` ![](https://example.com) ``',
    '\tcode ![](https://example.com)',
    '$![](https://example.com)$',
    '<!-- <img src="https://example.com"> --> text',
  ])('finds no load in a complete note that is %j', (note) => expect(remoteLoads(note, true)).toEqual([]));

  it.each([
    '\\`![](https://example.com)`',
    '[a](x`y) ![](https://example.com) `z`',
    '<p title="`" background="https://example.com" id="`">',
    '<p title="<!--"><img src="https://example.com"><p title="-->">',
    '<div><!-- --!><img src="https://example.com"> --></div>',
    '<style><!-- </style><img src="https://example.com">',
    '---\na:\n\n    ![](https://example.com)\n---\n',
    '```\na\n```\n![](https://example.com)',
    '`a` `![](https://example.com)',
    '%% `a` ![](https://example.com) %%',
  ])('is not misled by %j', (note) => expect(remoteLoads(note, true).join()).toContain('https://example.com'));

  it.each(['`', '`` ` ', '<!--', '<div ', '<b x="', '```\n', '> ', '- `a`\n', '%%', '$a', '~~~\n\n', '|`a`'])('reads a 200 KB note of %j in time', (piece) => {
    const source = piece.repeat(Math.ceil(200_000 / piece.length));
    const start = performance.now();
    remoteLoads(source, true);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});
