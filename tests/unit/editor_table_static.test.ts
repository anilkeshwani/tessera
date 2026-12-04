import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { styleStaticTables } from '@/editor/live/tableStatic';

const render = (source: string) => {
  const md = new MarkdownIt(), tokens = md.parse(source, {});
  styleStaticTables(tokens);
  return md.renderer.render(tokens, md.options, {});
};

describe('static table layout for print and HTML', () => {
  it('gives prose a readable minimum and preserves explicit numeric alignment', () => {
    const html = render('| Label | Description | Count |\n| --- | --- | ---: |\n| Station | An invented observation with enough text to wrap in a narrow column. | 42 |');
    expect(html).toContain('class="md-table-static"');
    expect(html).toContain('--table-cell-min:7ch');
    expect(html).toContain('--table-cell-min:13ch');
    expect(html).toContain('text-align:right');
  });
  it('measures displayed link labels and handles separate tables', () => {
    const html = render('| A |\n| --- |\n| [small](https://example.invalid/a-long-destination) |\n\n| B |\n| --- |\n| tiny |');
    expect(html.match(/md-table-static/g)).toHaveLength(2);
    expect(html).toContain('--table-cell-min:5ch');
    expect(html).toContain('--table-cell-min:4ch');
  });
});
