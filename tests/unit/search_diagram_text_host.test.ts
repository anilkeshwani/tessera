import { describe, expect, it, vi } from 'vitest';
import { SearchCore } from '@/core/search/core';
import { createSearchHost, type SearchReply } from '@/core/search/host';

const DIAGRAM = `<mxfile><diagram id="p" name="Harbor page"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" value="Lighthouse keeper" vertex="1" parent="1"><mxGeometry width="80" height="40" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

describe('search host with diagram files', () => {
  it('converts diagram XML to its labels when it receives the text, not before', async () => {
    const replies: SearchReply[] = [];
    const handle = createSearchHost((r) => replies.push(r), new SearchCore(), () => null);
    handle({ type: 'set', items: [{ path: 'Harbor.drawio', mtime: 1, ctime: 1, size: DIAGRAM.length }] });
    // The host receives the raw XML, as the page sends it.
    handle({ type: 'set', items: [{ path: 'Harbor.drawio', mtime: 1, ctime: 1, size: DIAGRAM.length, text: DIAGRAM }] });
    const search = async (id: number, query: string) => {
      handle({ type: 'query', id, query, options: {} });
      await vi.waitFor(() => expect(replies.some((r) => r.id === id && r.done)).toBe(true));
      return replies.filter((r) => r.id === id).flatMap((r) => r.results.map((x) => x.path));
    };
    expect(await search(1, 'Lighthouse')).toEqual(['Harbor.drawio']);
    expect(await search(2, 'Harbor page')).toContain('Harbor.drawio');
    // XML markup is not searchable text.
    expect(await search(3, 'mxGraphModel')).toEqual([]);
  });
});
