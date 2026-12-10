import { budgetMs } from '../timingBudget';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { constants, deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { inflateRaw, InflateLimitError } from '@/features/diagrams/model/inflate';
import { decodePagePayload, DEFAULT_LIMITS, readDiagram, type DiagramDoc } from '@/features/diagrams/model/reader';
import { attr, encodeAttrValue, parseXml, serialize, XmlError } from '@/features/diagrams/model/xml';

function graph(cells = ''): string {
  return `<mxGraphModel grid="1"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells}</root></mxGraphModel>`;
}

function compress(xml: string): string {
  return Buffer.from(deflateRawSync(Buffer.from(encodeURIComponent(xml)))).toString('base64');
}

function read(text: string, limits?: Partial<typeof DEFAULT_LIMITS>): DiagramDoc {
  const doc = readDiagram(text, limits);
  if ('error' in doc) throw new Error(doc.message);
  return doc;
}

describe('draw.io reader', () => {
  it('reads the synthetic fixture', () => {
    const xml = readFileSync(new URL('../fixtures/diagrams/synthetic_100.drawio', import.meta.url), 'utf8');
    const { pages, root, ambiguous } = read(xml);
    expect(root).toBe('mxfile');
    expect(ambiguous).toBe(false);
    expect(pages).toHaveLength(1);
    const [page] = pages;
    expect(page).toMatchObject({ id: 'p1', name: 'Page-1', compressed: false, settings: { gridSize: '10' } });
    expect(page.cells).toHaveLength(201);
    expect(page.cells.filter((cell) => cell.kind === 'vertex')).toHaveLength(100);
    expect(page.cells.filter((cell) => cell.kind === 'edge')).toHaveLength(99);
    expect(page.cells.filter((cell) => cell.isLayer).map((cell) => cell.id)).toEqual(['1']);
    expect(page.cells.find((cell) => cell.id === 'v0')?.geometry).toEqual({
      x: 0, y: 0, width: 120, height: 60, relative: false,
      offset: null, points: [], sourcePoint: null, targetPoint: null, alternateBounds: null,
    });
    expect(page.cells.find((cell) => cell.id === 'e0')).toMatchObject({ sourceId: 'v0', targetId: 'v1' });
  });

  it('reads mixed payloads and preserves their spans in the file', () => {
    const rawLink = 'Café &amp; &quot;tea&quot;';
    const compressedXml = graph(`<object id='coffee' label='Café 🥐' link='${rawLink}'><mxCell parent="1" vertex="1"/></object>`);
    const compressed = compress(compressedXml);
    const compressedPayload = `\n  ${compressed.slice(0, 16)}\n  ${compressed.slice(16)}\t\n`;
    const inlinePayload = `\n${graph()}\n`;
    const xml = `<mxfile compressed="false"><diagram id="a" name="Café &amp; tea">${compressedPayload}</diagram><diagram id="b" name="Inline">${inlinePayload}</diagram></mxfile>`;
    const doc = read(xml);
    expect(doc.ambiguous).toBe(false);
    expect(doc.pages).toMatchObject([
      { id: 'a', name: 'Café & tea', index: 0, compressed: true, ambiguous: false },
      { id: 'b', name: 'Inline', index: 1, compressed: false, ambiguous: false },
    ]);
    const [packed, inline] = doc.pages;
    const decodeBudget = Buffer.byteLength(encodeURIComponent(compressedXml));
    expect(xml.slice(packed.payloadStart, packed.payloadEnd)).toBe(compressedPayload);
    expect(xml.slice(inline.payloadStart, inline.payloadEnd)).toBe(inlinePayload);
    expect(decodePagePayload(compressedPayload, decodeBudget)).toBe(compressedXml);
    const { link, linkSpan } = packed.cells[2];
    expect(link).toBe('Café & "tea"');
    expect(linkSpan?.quote).toBe("'");
    expect(compressedXml.slice(linkSpan?.start, linkSpan?.end)).toBe(rawLink);
  });

  it('reads a bare graph and indexes siblings in file order', () => {
    const model = '<mxGraphModel pageScale="2"><root><mxCell id="layer" parent="root"/><mxCell id="a" parent="layer" vertex="1"/><mxCell id="root"/><mxCell id="b" parent="layer"/><mxCell id="overlay" parent="root"/></root></mxGraphModel>';
    const xml = `<?xml version="1.0"?>\n${model}\n`;
    const { root, pages, ambiguous } = read(xml);
    expect(root).toBe('mxGraphModel');
    expect(ambiguous).toBe(false);
    expect(pages).toHaveLength(1);
    const [page] = pages;
    expect(page).toMatchObject({ id: undefined, name: 'Page-1', index: 0, compressed: false, settings: { pageScale: '2' } });
    expect(xml.slice(page.payloadStart, page.payloadEnd)).toBe(model);
    expect(page.cells.map(({ id, index, kind, isLayer }) => [id, index, kind, isLayer])).toEqual([
      ['layer', 0, 'other', true], ['a', 0, 'vertex', false], ['root', 0, 'other', false],
      ['b', 1, 'other', false], ['overlay', 1, 'other', true],
    ]);
  });

  it('reads wrapper attributes, children and raw link spans in inline XML', () => {
    const rawLink = 'notes/orchard?view=&quot;wide&quot;&amp;zoom=2';
    const xml = `<mxfile><diagram id="orchard">${graph(`
      <object id='o' label='Orchard 🌱' link='${rawLink}' custom='green'>
        <mxCell id='inner' value='Unused' parent='1' vertex='1' visible='0' collapsed='1' connectable='0'/>
        <Extra z='2' a="a&amp;b">tag &lt;3</Extra>
      </object>
      <UserObject id='u' label='Gate' link="notes/gate"><mxCell parent='1'/></UserObject>
      <Foo id='f' label='Pond' link='notes/pond' property='blue'><mxCell parent='1'/><Extra/></Foo>
      <mxCell id='bare' parent='1' link='ignored' value='Bench'/>
    `)}</diagram></mxfile>`;
    const [object, userObject, custom, bare] = read(xml).pages[0].cells.slice(2);
    expect(object).toMatchObject({
      id: 'o', wrapperName: 'object', labelRaw: 'Orchard 🌱', labelText: 'Orchard 🌱',
      attrs: { id: 'o', label: 'Orchard 🌱', link: 'notes/orchard?view="wide"&zoom=2', custom: 'green' },
      link: 'notes/orchard?view="wide"&zoom=2', visible: false, collapsed: true, connectable: false,
    });
    expect(object.wrapperChildrenXml.trim()).toBe('<Extra z=\'2\' a="a&amp;b">tag &lt;3</Extra>');
    const start = xml.indexOf(rawLink);
    expect(object.linkSpan).toEqual({ start, end: start + rawLink.length, quote: "'" });
    expect(xml.slice(object.linkSpan?.start, object.linkSpan?.end)).toBe(rawLink);
    expect(userObject).toMatchObject({ id: 'u', wrapperName: 'UserObject', labelRaw: 'Gate', link: 'notes/gate', wrapperChildrenXml: '' });
    expect(custom).toMatchObject({
      id: 'f', wrapperName: 'Foo', labelRaw: 'Pond', link: 'notes/pond', attrs: { property: 'blue' }, wrapperChildrenXml: '<Extra/>',
    });
    expect(bare).toMatchObject({
      id: 'bare', labelRaw: 'Bench', attrs: {}, link: undefined, linkSpan: undefined,
      visible: true, collapsed: false, connectable: true, geometry: null,
    });
  });

  it('renders HTML labels only with html=1', () => {
    const label = '&lt;b&gt;Auth&lt;/b&gt;&lt;br&gt;service &amp;amp; db';
    const model = graph(`
      <mxCell id="a" parent="1" style="html=1;" value="${label}"/>
      <mxCell id="b" parent="1" value="${label}"/>
      <mxCell id="c" parent="1" style="html=1;" value="&lt;div title='2 &gt; 1'&gt;A&amp;nbsp;B&lt;/div&gt;&lt;br/&gt;&lt;p&gt;&amp;lt;C&amp;gt; &amp;quot;D&amp;quot; &amp;#39;E&amp;#39;&lt;/p&gt;&amp;#x1f331;"/>
    `);
    const [html, plain, entities] = read(model).pages[0].cells.slice(2);
    expect(html.labelRaw).toBe('<b>Auth</b><br>service &amp; db');
    expect(html.labelText).toBe('Auth\nservice & db');
    expect(plain.labelText).toBe(html.labelRaw);
    expect(entities.labelText).toBe('A\u00a0B\n<C> "D" \'E\'\n🌱');
  });

  it('keeps style order and the leading token that clears defaults', () => {
    const model = graph(`
      <mxCell id="a" parent="1" style="ellipse;whiteSpace=wrap;fillColor=#fff;fillColor=#000;"/>
      <mxCell id="b" parent="1" style=";rounded=1;;custom=a=b;__proto__=value;;"/>
      <mxCell id="c" parent="1" style=";"/>
    `);
    const [repeated, defaultsCleared, clearOnly] = read(model).pages[0].cells.slice(2);
    expect(repeated.styleTokens).toEqual(['ellipse', 'whiteSpace=wrap', 'fillColor=#fff', 'fillColor=#000']);
    expect(repeated.styleMap).toEqual({ ellipse: true, whiteSpace: 'wrap', fillColor: '#000' });
    expect(repeated.styleAmbiguous).toBe(true);
    expect(defaultsCleared.styleTokens).toEqual(['', 'rounded=1', '', 'custom=a=b', '__proto__=value']);
    expect(defaultsCleared.styleMap.custom).toBe('a=b');
    expect(defaultsCleared.styleMap.__proto__).toBe('value');
    expect(defaultsCleared.styleAmbiguous).toBe(false);
    expect(clearOnly.styleTokens).toEqual(['']);
  });

  it('reads edge waypoints, endpoints, alternate bounds and relative label offsets', () => {
    const model = graph(`
      <mxCell id="e" parent="1" edge="1" source="a" target="b">
        <mxGeometry x="invalid" relative="1">
          <mxPoint as="sourcePoint" x="1.5" y="-2"/>
          <mxPoint as="targetPoint" x="8" y="9"/>
          <Array as="points"><mxPoint x="3" y="4"/><mxPoint x="6"/></Array>
          <mxRectangle as="alternateBounds" x="1" y="2" width="30" height="40"/>
        </mxGeometry>
      </mxCell>
      <mxCell id="label" parent="e" vertex="1" value="Route">
        <mxGeometry x="0.25" y="-1" relative="1"><mxPoint as="offset" x="12" y="-3"/></mxGeometry>
      </mxCell>
    `);
    const [edge, label] = read(model).pages[0].cells.slice(2);
    expect(edge).toMatchObject({ kind: 'edge', sourceId: 'a', targetId: 'b' });
    expect(edge.geometry).toEqual({
      x: 0, y: 0, width: 0, height: 0, relative: true, offset: null,
      points: [{ x: 3, y: 4 }, { x: 6, y: 0 }], sourcePoint: { x: 1.5, y: -2 },
      targetPoint: { x: 8, y: 9 }, alternateBounds: { x: 1, y: 2, width: 30, height: 40 },
    });
    expect(label).toMatchObject({
      kind: 'vertex', isLayer: false, parentId: 'e', index: 0,
      geometry: { x: 0.25, y: -1, relative: true, offset: { x: 12, y: -3 } },
    });
  });

  it('reports duplicate cell ids and missing or duplicate page ids', () => {
    const duplicateCells = read(graph('<mxCell id="1" parent="0"/>'));
    expect(duplicateCells.ambiguous).toBe(true);
    expect(duplicateCells.pages[0].ambiguous).toBe(true);
    expect(duplicateCells.pages[0].cells.map((cell) => cell.id)).toEqual(['0', '1', '1']);

    const missing = read(`<mxfile><diagram>${graph()}</diagram><diagram>${graph()}</diagram></mxfile>`);
    expect(missing.ambiguous).toBe(true);
    expect(missing.pages).toMatchObject([
      { id: undefined, name: 'Page-1', ambiguous: false }, { id: undefined, name: 'Page-2', ambiguous: false },
    ]);
    expect(read(`<mxfile><diagram id="a">${graph()}</diagram><diagram id="a">${graph()}</diagram></mxfile>`).ambiguous).toBe(true);
    expect(read(`<mxfile><diagram>${graph()}</diagram></mxfile>`).ambiguous).toBe(false);
  });

  it('applies file and cell limits and reports malformed input as a parse error', () => {
    expect(readDiagram(graph(), { maxText: 1 })).toMatchObject({ error: 'too-large' });
    expect(readDiagram(graph(), { maxCells: 1 })).toMatchObject({ error: 'too-many-cells' });
    expect(readDiagram(`<mxfile><diagram>${graph()}</diagram><diagram>${graph()}</diagram></mxfile>`, { maxCells: 3 }))
      .toMatchObject({ error: 'too-many-cells' });
    expect(read(graph(), { maxText: graph().length, maxCells: 2 }).pages[0].cells).toHaveLength(2);
    for (const xml of [
      '<mxGraphModel><root></mxGraphModel>', '<diagram/>', graph('<mxCell parent="1"/>'),
      '<mxfile><diagram>%%%!</diagram></mxfile>', `<mxfile><diagram>${compress('<bad/>')}</diagram></mxfile>`,
    ]) {
      expect(readDiagram(xml)).toMatchObject({ error: 'parse' });
    }
  });

  it('sums inflated byte limits across compressed pages', () => {
    const model = graph('<mxCell id="green" parent="1" value="🌱"/>');
    const page = compress(model);
    const xml = `<mxfile><diagram id="a">${page}</diagram><diagram id="b">${page}</diagram></mxfile>`;
    const bytesPerPage = Buffer.byteLength(encodeURIComponent(model));
    expect(read(xml, { maxInflated: bytesPerPage * 2 }).pages).toHaveLength(2);
    expect(readDiagram(xml, { maxInflated: bytesPerPage * 2 - 1 })).toMatchObject({ error: 'inflated-too-large' });
    expect(readDiagram(xml, { maxInflated: 1 })).toMatchObject({ error: 'inflated-too-large' });
  });

  it('stops inflation of a 20 MiB payload at the byte cap', () => {
    const xml = `<mxfile><diagram>${compress('a'.repeat(20 * 1024 * 1024))}</diagram></mxfile>`;
    expect(readDiagram(xml)).toMatchObject({ error: 'inflated-too-large' });
  });

  it('reads 10,000 vertices and 10,000 edges within two seconds', () => {
    const count = 10_000;
    const vertices: string[] = [];
    const edges: string[] = [];
    for (let i = 0; i < count; i++) {
      vertices.push(`<mxCell id="v${i}" value="Node ${i}" style="rounded=1;html=1;whiteSpace=wrap;fillColor=#dae8fc;" vertex="1" parent="1"><mxGeometry x="${i % 100 * 160}" y="${Math.floor(i / 100) * 100}" width="120" height="60" as="geometry"/></mxCell>`);
      edges.push(`<mxCell id="e${i}" style="edgeStyle=orthogonalEdgeStyle;html=1;endArrow=block;" edge="1" parent="1" source="v${i}" target="v${(i + 1) % count}"><mxGeometry relative="1" as="geometry"/></mxCell>`);
    }
    const xml = `<mxfile><diagram id="perf">${graph(vertices.join('') + edges.join(''))}</diagram></mxfile>`;
    const start = performance.now();
    const doc = read(xml, { maxCells: count * 2 + 2 });
    const elapsed = performance.now() - start;
    console.log(`Parsed ${xml.length.toLocaleString('en-US')} characters and 20,002 cells in ${elapsed.toFixed(1)} ms`);
    expect(doc.pages[0].cells).toHaveLength(count * 2 + 2);
    expect(elapsed).toBeLessThan(budgetMs(2_000));
  });
});

describe('raw DEFLATE decoder', () => {
  it.each([0, 1, 6, 9])('round trips random buffers at level %s', (level) => {
    for (const size of [0, 1, 257, 4096, 70_000]) {
      const input = randomBytes(size);
      const compressed = deflateRawSync(input, { level });
      expect(Buffer.from(inflateRaw(compressed, size)).equals(input)).toBe(true);
    }
  });

  it('decodes stored, fixed and dynamic blocks with overlapping matches', () => {
    const input = Buffer.from('rrrooouuuttteee 12345, abcabcabcabc\n'.repeat(3000));
    const stored = deflateRawSync(input, { level: 0 });
    const fixed = deflateRawSync(input, { strategy: constants.Z_FIXED });
    const dynamic = deflateRawSync(input, { level: 9 });
    expect([stored, fixed, dynamic].map((bytes) => (bytes[0] >> 1) & 3)).toEqual([0, 1, 2]);
    for (const bytes of [stored, fixed, dynamic]) {
      expect(Buffer.from(inflateRaw(bytes, input.length)).equals(input)).toBe(true);
      expect(() => inflateRaw(bytes, input.length - 1)).toThrow(InflateLimitError);
    }
  });

  it('rejects reserved block types, invalid stored lengths and truncated streams', () => {
    expect(() => inflateRaw(new Uint8Array([7]), 100)).toThrow('Reserved DEFLATE block type');
    expect(() => inflateRaw(new Uint8Array([1, 1, 0, 0, 0]), 100)).toThrow('Invalid DEFLATE stored block length');
    const compressed = deflateRawSync(Buffer.from('abcdef'.repeat(1000)));
    expect(() => inflateRaw(compressed.subarray(0, 2), 6000)).toThrow('Truncated DEFLATE stream');
  });
});

describe('XML tokenizer', () => {
  it('keeps exact UTF-16 spans and decodes entities in text and attributes', () => {
    const xml = `\ufeff<?xml version="1.0"?>\n<root second='🌱' first = "&amp;&lt;&gt;&quot;&apos;&#10;&#9;&#x1F331;">before &amp; &#65;&#x1F331;<叶 a=''/></root>\n`;
    const root = parseXml(xml);
    expect(root.attrs.map(({ name }) => name)).toEqual(['second', 'first']);
    expect(attr(root, 'first')).toBe('&<>"\'\n\t🌱');
    expect(attr(root, 'absent')).toBeUndefined();
    for (const { raw, quote, valueStart, valueEnd } of root.attrs) {
      expect(xml.slice(valueStart, valueEnd)).toBe(raw);
      expect(xml[valueStart - 1]).toBe(quote);
      expect(xml[valueEnd]).toBe(quote);
    }
    expect(root.attrs[1].valueStart).toBe(xml.indexOf('&amp;'));
    expect(root.children[0]).toEqual({ text: 'before & A🌱' });
    const child = root.children[1];
    if (!('name' in child)) throw new Error('Expected a child element');
    expect(child.name).toBe('叶');
    expect(xml.slice(child.start, child.end)).toBe("<叶 a=''/>");
    expect(xml.slice(child.innerStart, child.innerEnd)).toBe('');
    expect(child.attrs[0].valueStart).toBe(child.attrs[0].valueEnd);
    expect(xml.slice(root.innerStart, root.innerEnd)).toBe("before &amp; &#65;&#x1F331;<叶 a=''/>");
    expect(xml.slice(root.start, root.end)).toBe(xml.slice(xml.indexOf('<root'), -1));
  });

  it('skips comments, CDATA, processing instructions and the doctype', () => {
    const xml = '<!DOCTYPE root [<!ENTITY ignored "]>"><!-- ]> -->]><?before ok?><root>one<!-- <bad/> --><![CDATA[<ignored a="&"/>]]><?inside ok?><child/>two</root>';
    const root = parseXml(xml);
    expect(serialize(root)).toBe('<root>one<child/>two</root>');
  });

  it('re-escapes attribute values in their original order and quote style', () => {
    const root = parseXml('<root z=\'&apos;&quot;&#10;&#9;\' a="&amp;&lt;">&lt;&amp;&gt;</root>');
    expect(serialize(root)).toBe('<root z=\'&apos;"&#10;&#9;\' a="&amp;&lt;">&lt;&amp;&gt;</root>');
    expect(encodeAttrValue('&<"\'\r\n\t', '"')).toBe('&amp;&lt;&quot;\'&#13;&#10;&#9;');
    expect(encodeAttrValue('&<"\'\r\n\t', "'")).toBe('&amp;&lt;"&apos;&#13;&#10;&#9;');
  });

  it.each([
    ['<root><child>', 6], ['<root><child></root>', 13], ['<root a=bad/>', 8],
    ['<root a="x" a="y"/>', 12], ['<root a="x"b="y"/>', 11], ['<root>x &bogus;</root>', 8],
    ['<root>&#xD800;</root>', 6], ['<root><!--oops</root>', 6], ['<root><![CDATA[oops</root>', 6],
    ['<root a="oops/>', 8], ['<root>one</root><second/>', 16],
  ] as const)('reports the offset in malformed XML %s', (xml, offset) => {
    expect(() => parseXml(xml)).toThrow(XmlError);
    expect(() => parseXml(xml)).toThrow(expect.objectContaining({ offset }));
  });
});

describe('demo vault diagram', () => {
  it('parses with two pages and the note links its shapes carry', async () => {
    const { demoVaultFiles } = await import('../../src/platform/demoVault');
    const doc = readDiagram(demoVaultFiles()['Diagrams/Garden workflow.drawio'] as string);
    if ('error' in doc) throw new Error(doc.message);
    expect(doc.ambiguous).toBe(false);
    expect(doc.pages.map((p) => p.name)).toEqual(['Build plan', 'Library kiosk']);
    expect(doc.pages.flatMap((p) => p.cells.map((c) => c.link).filter(Boolean))).toEqual([
      '[[Tool shed inventory]]', '[[Rooftop garden build]]', '[[Rain barrel install]]', '[[Seed swap event]]', '[[Community library kiosk]]', '[[Neighborhood map zine]]',
    ]);
  });
});
