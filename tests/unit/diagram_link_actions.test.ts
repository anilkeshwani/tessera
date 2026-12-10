import { describe, expect, it } from 'vitest';
import { buildLinkAction, parseLinkAction, type LinkSpec } from '../../src/features/diagrams/linkActions';

describe('diagram links', () => {
  it.each([
    [{ kind: 'none' }, ''],
    [{ kind: 'url', href: '[[Meeting notes]]' }, '[[Meeting notes]]'],
    [{ kind: 'url', href: 'notes/Meeting.md' }, 'notes/Meeting.md'],
    [{ kind: 'url', href: 'mailto:team@example.test' }, 'mailto:team@example.test'],
    [{ kind: 'page', pageId: 'page-2' }, 'data:page/id,page-2'],
  ] satisfies [LinkSpec, string][])('round-trips %j', (spec, link) => {
    expect(buildLinkAction(spec)).toBe(link);
    expect(parseLinkAction(link)).toEqual(spec);
  });

  it('reads and writes the stock action sequence', () => {
    const spec: LinkSpec = {
      kind: 'action',
      actions: [
        { type: 'open', href: 'https://example.test/reference' },
        { type: 'open', href: 'data:page/id,page-2' },
        { type: 'toggle', target: { cells: ['layer-1'] } },
        { type: 'show', target: { tags: ['ready', 'reviewed'] } },
        { type: 'hide', target: { cells: ['layer-2'], tags: ['draft'] } },
        { type: 'select', target: { cells: ['box-1'] } },
      ],
      title: 'Review diagram',
    };
    const link = 'data:action/json,{"actions":[' +
      '{"open":"https://example.test/reference"},{"open":"data:page/id,page-2"},' +
      '{"toggle":{"cells":["layer-1"]}},{"show":{"tags":["ready","reviewed"]}},' +
      '{"hide":{"cells":["layer-2"],"tags":["draft"]}},{"select":{"cells":["box-1"]}}' +
      '],"title":"Review diagram"}';
    expect(parseLinkAction(link)).toEqual(spec);
    expect(buildLinkAction(spec)).toBe(link);
  });

  it.each([
    'javascript:alert(1)',
    'java\tscript:alert(1)',
    'data:text/html,unsafe',
    'file:///tmp/unsafe',
    '//external.test/path',
    'data:action/json,{"actions":[{"show":{"cells":["1"]}}]}',
  ])('rejects an open action targeting %j', (href) => {
    const raw = 'data:action/json,' + JSON.stringify({ actions: [{ open: href }] });
    expect(parseLinkAction(raw)).toEqual({ kind: 'unknown', raw });
    expect(() => buildLinkAction({ kind: 'action', actions: [{ type: 'open', href }] }))
      .toThrow('This link type is not supported.');
  });

  it.each([
    'javascript:alert(1)',
    'data:page/id,',
    'data:action/json,{',
    'data:action/json,{"actions":[]}',
    'data:action/json,{"actions":[{"toggle":{"tags":"ready"}}]}',
    'data:action/json,{"actions":[{"toggle":{"tags":["two words"]}}]}',
    'data:action/json,{"actions":[{"select":{"cells":[null]}}]}',
    'data:action/json,{"actions":[{"show":{"cells":["1"],"layers":["2"]}}]}',
    'data:action/json,{"actions":[{"toggle":{"cells":["1"]},"eval":"alert(1)"}]}',
  ])('preserves unsupported links as raw text (%j)', (raw) => {
    expect(parseLinkAction(raw)).toEqual({ kind: 'unknown', raw });
  });
});
