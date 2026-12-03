import { describe, expect, it } from 'vitest';
import { colorCss, extractSubpath, parseCanvas, patchObject, safeHttpUrl, serializeCanvas } from '@/features/canvas/model';

const SAMPLE = `{
\t"nodes":[
\t\t{"id":"g1","type":"group","x":-300,"y":-460,"width":610,"height":200,"label":"JSON Canvas","futureKey":{"a":1}},
\t\t{"id":"f1","type":"file","file":"readme.md","subpath":"#Intro","x":-280,"y":-200,"width":570,"height":560,"color":"6"},
\t\t{"id":"t1","type":"text","text":"Learn **more**","x":40,"y":-440,"width":250,"height":160,"color":"#FF0000"},
\t\t{"id":"l1","type":"link","url":"https://jsoncanvas.org","x":360,"y":-400,"width":400,"height":400},
\t\t{"id":"z1","type":"sticker","emoji":"*","x":0,"y":0,"width":10,"height":10}
\t],
\t"edges":[
\t\t{"id":"e1","fromNode":"f1","fromSide":"right","toNode":"t1","toSide":"left","label":"see","weight":3}
\t],
\t"metadata":{"version":"1.0-x"}
}`;

describe('canvas model', () => {
  it('round trips every node type with unknown fields untouched', () => {
    const doc = parseCanvas(SAMPLE);
    expect(doc.nodes.map((n) => n.type)).toEqual(['group', 'file', 'text', 'link', 'sticker']);
    const again = parseCanvas(serializeCanvas(doc, doc.format));
    expect(again.nodes).toEqual(JSON.parse(SAMPLE).nodes);
    expect(again.edges).toEqual(JSON.parse(SAMPLE).edges);
    expect(again.format.top.metadata).toEqual({ version: '1.0-x' });
    expect(again.nodes[0].futureKey).toEqual({ a: 1 });
    expect(again.edges[0].weight).toBe(3);
  });

  it('keeps top-level key order and indentation style', () => {
    const doc = parseCanvas(SAMPLE);
    const out = serializeCanvas(doc, doc.format);
    expect(Object.keys(JSON.parse(out))).toEqual(['nodes', 'edges', 'metadata']);
    expect(out).toContain('\n\t\t{');
    const spaced = parseCanvas('{\n  "edges": [],\n  "nodes": []\n}\n');
    const text = serializeCanvas(spaced, spaced.format);
    expect(text).toBe('{\n  "edges": [],\n  "nodes": []\n}\n');
    const compact = parseCanvas('{"nodes":[]}');
    expect(serializeCanvas(compact, compact.format)).toBe('{"nodes":[]}');
  });

  it('does not write absent defaults and rounds geometry', () => {
    const doc = parseCanvas('{"nodes":[{"id":"a","type":"text","text":"x","x":1,"y":2,"width":3,"height":4}],"edges":[{"id":"e","fromNode":"a","toNode":"a"}]}');
    const moved = { ...doc, nodes: [patchObject(doc.nodes[0], { x: 10.6, y: -3.2 })] };
    const out = JSON.parse(serializeCanvas(moved, doc.format));
    expect(out.nodes[0]).toEqual({ id: 'a', type: 'text', text: 'x', x: 11, y: -3, width: 3, height: 4 });
    expect(out.edges[0]).toEqual({ id: 'e', fromNode: 'a', toNode: 'a' });
  });

  it('parses an empty file and rejects malformed JSON', () => {
    const empty = parseCanvas('');
    expect(empty.nodes).toEqual([]);
    expect(serializeCanvas(empty, empty.format)).toBe('{}');
    expect(() => parseCanvas('{"nodes": [')).toThrow();
    expect(() => parseCanvas('[]')).toThrow();
  });

  it('patchObject deletes keys set to undefined and keeps identity when unchanged', () => {
    const n = { id: 'a', color: '1' };
    expect(patchObject(n, { color: '1' })).toBe(n);
    expect(patchObject(n, { color: undefined })).toEqual({ id: 'a' });
  });

  it('maps preset and hex colors', () => {
    expect(colorCss('1')).toBe('var(--color-red)');
    expect(colorCss('6')).toBe('var(--color-purple)');
    expect(colorCss('#FF0000')).toBe('#FF0000');
    expect(colorCss('7')).toBeUndefined();
    expect(colorCss('red')).toBeUndefined();
  });

  it('extracts heading and block sections', () => {
    const note = '# A\nintro\n## B\nbee\n### C\nsee\n## D\ndee\n\npara one\npara two ^blk\n';
    expect(extractSubpath(note, '#B')).toBe('## B\nbee\n### C\nsee');
    expect(extractSubpath(note, '#B#C')).toBe('### C\nsee');
    expect(extractSubpath(note, '#^blk')).toBe('para one\npara two');
    expect(extractSubpath(note, '#Missing')).toBe(note);
  });

  it('accepts only http and https URLs', () => {
    expect(safeHttpUrl('https://jsoncanvas.org/spec')).toBe('https://jsoncanvas.org/spec');
    expect(safeHttpUrl('  http://example.com ')).toBe('http://example.com/');
    expect(safeHttpUrl('HTTPS://Example.com')).toBe('https://example.com/');
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', '  javascript:alert(1)', '\tjavascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', 'vbscript:msgbox(1)', 'example.com', '', 42, null]) {
      expect(safeHttpUrl(bad)).toBeNull();
    }
  });
});
