// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { buildHtmlDocument } from '@/features/workflow/importexport/htmlDocument';
import { addHeadingAnchors, buildToc, toPlainText, toRichClipboardHtml } from '@/features/workflow/importexport/richCopy';

const host = (html: string) => {
  const d = document.createElement('div');
  d.innerHTML = html;
  return d;
};

describe('rich clipboard HTML', () => {
  it('inlines heading, table and code styles', () => {
    const out = toRichClipboardHtml(host('<h2>Title</h2><table><tr><th>A</th></tr><tr><td>1</td></tr></table><pre><code><span class="tok-keyword">let</span></code></pre>'));
    expect(out).toContain('<h2 style="font-size:1.5em');
    expect(out).toMatch(/<td style="border:1px solid #999/);
    expect(out).toMatch(/<th style="border:1px solid #999/);
    expect(out).toMatch(/<pre style="background:#f6f8fa/);
  });
  it('turns task checkboxes into text', () => {
    const out = toRichClipboardHtml(host('<ul><li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" checked> done</li><li><input type="checkbox"> open</li></ul>'));
    expect(out).not.toContain('<input');
    expect(out).toContain('☑  done');
    expect(out).toContain('☐  open');
  });
  it('styles callouts as bordered blocks and drops the fold control', () => {
    const out = toRichClipboardHtml(host('<div class="callout md-callout"><div class="md-callout-title">Note<div class="md-callout-fold"></div></div><div class="md-callout-content">Body</div></div>'));
    expect(out).toContain('border:1px solid #888');
    expect(out).not.toContain('md-callout-fold');
  });
  it('keeps small data images and replaces others with alt text', () => {
    const out = toRichClipboardHtml(host('<img src="data:image/png;base64,AAAA" alt="small"><img src="blob:x" alt="remote"><img src="data:image/png;base64,' + 'A'.repeat(50) + '" alt="big">'), { maxImageChars: 40 });
    expect(out).toContain('src="data:image/png;base64,AAAA"');
    expect(out).toContain('[remote]');
    expect(out).toContain('[big]');
  });
  it('renders wikilinks as text or tessera links', () => {
    const html = '<a class="internal-link" data-href="Other note" href="Other note">Other</a>';
    expect(toRichClipboardHtml(host(html))).toBe('Other');
    expect(toRichClipboardHtml(host(html), { wikilinks: 'tessera', vaultName: 'V' })).toContain('href="tessera://open?vault=V&amp;file=Other%20note"');
  });
  it('removes scripts, handlers and javascript links', () => {
    const out = toRichClipboardHtml(host('<p onclick="x()">a<script>bad()</script><a href="javascript:alert(1)">b</a><iframe></iframe></p>'));
    expect(out).not.toMatch(/onclick|script|javascript|iframe/);
  });
  it('keeps footnote anchors and drops back references', () => {
    const out = toRichClipboardHtml(host('<p>x<sup class="md-footnote-ref"><a href="#fn-1" id="fnref-1-0">1</a></sup></p><ol><li id="fn-1" class="md-footnote">note <a href="#fnref-1-0" class="md-footnote-backref">b</a></li></ol>'));
    expect(out).toContain('href="#fn-1"');
    expect(out).toContain('id="fn-1"');
    expect(out).not.toContain('md-footnote-backref');
  });
  it('marks math without KaTeX output as monospace', () => {
    expect(toRichClipboardHtml(host('<span class="md-math">x^2</span>'))).toContain('font-family:monospace');
  });
  it('writes plain text with line breaks between blocks', () => {
    expect(toPlainText(host('<h1>T</h1><p>a</p><ul><li>b</li></ul>'))).toBe('T\na\nb');
  });
});

describe('anchors and contents', () => {
  it('gives headings unique ids and fixes internal heading links', () => {
    const root = host('<h1>Intro</h1><h2>Setup steps</h2><h2>Intro</h2><p><a href="#Setup steps">go</a></p>');
    const hs = addHeadingAnchors(root);
    expect(hs.map((h) => h.id)).toEqual(['intro', 'setup-steps', 'intro-1']);
    expect(root.querySelector('p a')!.getAttribute('href')).toBe('#setup-steps');
    expect(() => addHeadingAnchors(host('<h1>A</h1><a href="#50%">x</a>'))).not.toThrow();
  });
  it('keeps renderer-assigned heading ids and links to them', () => {
    const root = host('<h1 id="intro">Intro</h1><h2 id="setup-steps">Setup steps</h2><p><a href="#Setup steps">go</a></p>');
    const hs = addHeadingAnchors(root);
    expect(hs.map((h) => h.id)).toEqual(['intro', 'setup-steps']);
    expect(root.querySelector('p a')!.getAttribute('href')).toBe('#setup-steps');
    expect(buildToc(hs)).toContain('<a href="#setup-steps">Setup steps</a>');
  });
  it('renames a heading whose id collides with a footnote', () => {
    const root = host('<h2 id="fn-1">fn 1</h2><ol><li id="fn-1">note</li></ol>');
    const [h] = addHeadingAnchors(root);
    expect(h.id).not.toBe('fn-1');
    expect(root.querySelectorAll('[id="fn-1"]')).toHaveLength(1);
    expect(root.querySelector('li')!.id).toBe('fn-1');
  });
  it('builds an indented contents list', () => {
    const toc = buildToc([{ level: 1, text: 'A', id: 'a' }, { level: 2, text: 'B <x>', id: 'b' }]);
    expect(toc).toContain('<a href="#a">A</a>');
    expect(toc).toContain('margin-left:1.25em"><a href="#b">B &lt;x&gt;</a>');
    expect(buildToc([])).toBe('');
  });
  it('adds page number print CSS to the exported document', () => {
    const doc = buildHtmlDocument({ title: 't', bodyHtml: '', variables: {} });
    expect(doc).toContain('@bottom-center{content:counter(page)');
  });
});

describe('local image filter', () => {
  it('accepts only blob URLs so remote images are never fetched', async () => {
    const { isLocalBlobSrc } = await import('@/features/workflow/importexport/richCopy');
    expect(isLocalBlobSrc('blob:app://x/1')).toBe(true);
    expect(isLocalBlobSrc('https://example.com/a.png')).toBe(false);
    expect(isLocalBlobSrc('http://example.com/a.png')).toBe(false);
  });
});

describe('remote references', () => {
  it('strips srcset, style urls, media and external svg links', () => {
    const html = toRichClipboardHtml(host('<p style="background:url(https://t.example/x)">a</p><video src="https://t.example/v"></video><svg><use xlink:href="https://t.example/s#i"></use><use xlink:href="#local"></use></svg><img srcset="https://t.example/i 2x" src="data:image/png;base64,AA" alt="i">'));
    expect(html).not.toContain('t.example');
    expect(html).toContain('#local');
  });
});
