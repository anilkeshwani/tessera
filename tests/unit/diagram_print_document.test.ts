import { describe, expect, it } from 'vitest';
import { buildExportHtml, buildPrintHtml, checkedExportHtml, paperInches } from '../../src/features/diagrams/printDocument';
import type { PrintPage } from '../../src/features/diagrams/protocolAreas';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 180"><text>Drawing</text></svg>';
const page = (overrides: Partial<PrintPage> = {}): PrintPage => ({
  name: 'Overview', svg, width: 360, height: 180, links: [], ...overrides,
});
const opts = { paper: { width: 400, height: 600 }, landscape: false, fit: true, margins: 20 };

describe('diagram print document', () => {
  it('sets the paper, margins and one sheet per page', () => {
    const html = buildPrintHtml([page(), page({ name: 'Details' })], opts);
    expect(html).toContain('@page { size: 400px 600px; margin: 0 }');
    expect(html).toContain('width: 400px; height: 600px; padding: 20px');
    expect(html).toContain('width: 360px; height: 560px');
    expect(html.match(/<section class="sheet"/g)).toHaveLength(2);
    expect(html).toContain('aria-label="Details"');
    expect(html).toContain("default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:");
    expect(html).not.toContain('<script');
  });

  it('fits on either axis and keeps the drawing at actual size when fit is off', () => {
    const small = page({ width: 120, height: 60 });
    const tall = page({ width: 800, height: 1600 });
    expect(buildPrintHtml([small], opts)).toContain('width:360px;height:180px');
    expect(buildPrintHtml([tall], opts)).toContain('width:280px;height:560px');
    expect(buildPrintHtml([small], { ...opts, fit: false })).toContain('width:120px;height:60px');
    expect(buildPrintHtml([tall], { ...opts, fit: false })).toContain('width:800px;height:1600px');
    expect(buildPrintHtml([small], { ...opts, landscape: true })).toContain('@page { size: 600px 400px; margin: 0 }');
  });

  it('normalizes paper orientation and converts CSS pixels to inches', () => {
    expect(paperInches({ width: 816, height: 1056 }, true)).toEqual({ width: 11, height: 8.5 });
    expect(paperInches({ width: 1056, height: 816 }, false)).toEqual({ width: 8.5, height: 11 });
    expect(() => paperInches({ width: -1, height: 1056 }, false)).toThrow(/paper size/);
  });

  it('escapes page names and keeps inert labels and valid links', () => {
    const name = 'Plan "A" & <review>';
    const markup = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' +
      '<a xlink:href="https://example.org/?a=1&amp;b=2"><foreignObject>' +
      '<div xmlns="http://www.w3.org/1999/xhtml">Review</div></foreignObject></a>' +
      '<rect fill="url(#gradient)" /></svg>';
    const html = buildPrintHtml([page({ name, svg: `<?xml version="1.0"?>${markup}` })], opts);
    expect(html).toContain('aria-label="Plan &quot;A&quot; &amp; &lt;review&gt;"');
    expect(html).toContain(markup);
    expect(html).not.toContain('<?xml');

    const exported = buildExportHtml([page({ name, svg: markup })]);
    expect(checkedExportHtml(exported)).toBe(exported);
    expect(exported).toContain('<h2>Plan &quot;A&quot; &amp; &lt;review&gt;</h2>');
    expect(() => checkedExportHtml(exported.replace('</section>', '<script />></section>'))).toThrow();
  });

  it.each([
    '<svg><script /></svg>',
    '<svg><g ONCLICK="open()"/></svg>',
    '<svg><a href="javascript:open()"/></svg>',
    '<svg><a href="java&#x09;script&#58;open()"/></svg>',
    '<svg><foreignObject><iframe src="data:text/html,test"/></foreignObject></svg>',
    '<svg><foreignObject><object/></foreignObject></svg>',
    '<svg><foreignObject><embed/></foreignObject></svg>',
    '<svg><image href="https://example.org/photo.png"/></svg>',
    '<svg><rect fill="url(/pattern.svg#id)"/></svg>',
    '<svg></svg><svg></svg>',
  ])('rejects unsafe or invalid SVG and names the page: %s', (hostile) => {
    expect(() => buildPrintHtml([page(), page({ name: 'Rejected slide', svg: hostile })], opts)).toThrow(/Rejected slide/);
  });

  it('rejects invalid geometry', () => {
    expect(() => buildPrintHtml([page({ width: NaN })], opts)).toThrow(/Overview/);
    expect(() => buildPrintHtml([page()], { ...opts, margins: 210 })).toThrow(/print layout/);
    expect(() => buildPrintHtml([], opts)).toThrow(/no pages/);
  });
});
