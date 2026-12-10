// @vitest-environment happy-dom
import mermaid from 'mermaid';
import { beforeAll, describe, expect, test } from 'vitest';
import { encodeLabel, slug, toMermaid, type MermaidEdge, type MermaidInput, type MermaidNode } from '../../src/features/diagrams/mermaid/export';

let order = 0;
const node = (cellId: string, label: string, extra: Partial<MermaidNode> = {}): MermaidNode => ({ cellId, label, shape: 'rect', parent: null, cx: 0, cy: 0, order: order++, ...extra });
const edge = (cellId: string, source: string, target: string, extra: Partial<MermaidEdge> = {}): MermaidEdge => ({
  cellId, source, target, start: false, end: true, dashed: false, thick: false, labels: [], name: `${source} to ${target}`, ...extra,
});
const input = (p: Partial<MermaidInput>): MermaidInput => ({ nodes: [], containers: [], edges: [], simplified: [], leftOut: [], ...p });

beforeAll(() => mermaid.initialize({ startOnLoad: false }));
const parses = async (text: string) => expect(await mermaid.parse(text)).toBeTruthy();

describe('Mermaid export', () => {
  test('labels are quoted and encoded; empty labels survive the parser', async () => {
    expect(encodeLabel('a "b" #1 <c> & `d` | e\nf')).toBe('"a #quot;b#quot; #35;1 #lt;c#gt; #amp; #96;d#96; #124; e<br/>f"');
    expect(encodeLabel('literal <br/>')).toBe('"literal #lt;br/#gt;"');
    expect(encodeLabel('  ')).toBe('"#160;"');
    const out = toMermaid(input({ nodes: [node('a', ''), node('b', 'x | "y" <br/>')], edges: [edge('e', 'a', 'b', { labels: ['', 'p|q'] })] }));
    await parses(out.text);
  });

  test('ids are prefixed slugs, unique in model order, never reserved words', async () => {
    order = 0;
    const out = toMermaid(input({
      containers: [{ cellId: 'g', label: 'End', parent: null, cx: 0, cy: 0, order: 0 }],
      nodes: [node('a', 'end', { parent: 'g', order: 1 }), node('b', 'interpolate', { order: 2 }), node('c', 'End', { order: 3 }), node('d', '???', { order: 4 }), node('e', '', { order: 5 }), node('f', 'A very long label that goes past the limit', { order: 6 })],
      edges: [edge('x', 'a', 'b'), edge('y', 'c', 'd'), edge('z', 'e', 'f')],
    }));
    expect(out.text).toBe([
      'flowchart TD',
      '  subgraph g_end["End"]',
      '    n_end["end"]',
      '  end',
      '  n_interpolate["interpolate"]',
      '  n_end_2["End"]',
      '  n_1["???"]',
      '  n_2["#160;"]',
      '  n_a_very_long_label_that_g["A very long label that goes past the limit"]',
      '  n_end --> n_interpolate',
      '  n_end_2 --> n_1',
      '  n_2 --> n_a_very_long_label_that_g',
      '',
    ].join('\n'));
    expect(slug('Café — déjà vu')).toBe('cafe_deja_vu');
    await parses(out.text);
  });

  test('every shape form and edge operator parses', async () => {
    const shapes = ['rect', 'round', 'circle', 'stadium', 'rhombus', 'hexagon', 'cylinder', 'parallelogram'] as const;
    const nodes = shapes.map((s, i) => node(`s${i}`, s, { shape: s, order: i }));
    const edges = [
      edge('e1', 's0', 's1'),
      edge('e2', 's1', 's2', { end: false }),
      edge('e3', 's2', 's3', { start: true }),
      edge('e4', 's3', 's4', { dashed: true }),
      edge('e5', 's4', 's5', { dashed: true, end: false }),
      edge('e6', 's5', 's6', { thick: true }),
      edge('e7', 's6', 's7', { thick: true, end: false }),
      edge('e8', 's7', 's0', { start: true, end: false, labels: ['back', 'again'] }),
    ];
    const out = toMermaid(input({ nodes, edges }));
    expect(out.text).toContain('n_rect["rect"]');
    expect(out.text).toContain('n_round("round")');
    expect(out.text).toContain('n_circle(("circle"))');
    expect(out.text).toContain('n_stadium(["stadium"])');
    expect(out.text).toContain('n_rhombus{"rhombus"}');
    expect(out.text).toContain('n_hexagon{{"hexagon"}}');
    expect(out.text).toContain('n_cylinder[("cylinder")]');
    expect(out.text).toContain('n_parallelogram[/"parallelogram"/]');
    for (const line of ['n_rect --> n_round', 'n_round --- n_circle', 'n_circle <--> n_stadium', 'n_stadium -.-> n_rhombus', 'n_rhombus -.- n_hexagon', 'n_hexagon ==> n_cylinder', 'n_cylinder === n_parallelogram', 'n_rect -->|"back / again"| n_parallelogram']) {
      expect(out.text).toContain(`  ${line}\n`);
    }
    expect(out.simplified.map((r) => r.reason)).toEqual(['arrowhead at the start, written reversed', '2 labels joined into one']);
    await parses(out.text);
  });

  test('edges come after every subgraph, and direction follows the edges', async () => {
    order = 0;
    const out = toMermaid(input({
      containers: [{ cellId: 'g', label: 'Group', parent: null, cx: 0, cy: 0, order: 0 }, { cellId: 'h', label: 'Inner', parent: 'g', cx: 0, cy: 0, order: 1 }],
      nodes: [node('a', 'A', { parent: 'h', cx: 0, cy: 0, order: 2 }), node('b', 'B', { cx: 200, cy: 10, order: 3 })],
      edges: [edge('e', 'a', 'b'), edge('f', 'b', 'g')],
    }));
    const lines = out.text.trim().split('\n');
    expect(lines[0]).toBe('flowchart LR');
    expect(lines.lastIndexOf('  end')).toBeLessThan(lines.findIndex((l) => l.includes('-->')));
    expect(out.text).toContain('n_b --> g_group');
    await parses(out.text);
  });

  test('connectors whose endpoint is not exported are counted and reported', () => {
    const out = toMermaid(input({ nodes: [node('a', 'A')], edges: [edge('e', 'a', 'gone')], leftOut: [{ cellId: 'x', label: 'Connector A to ?', reason: 'an endpoint is missing', connector: true }] }));
    expect(out.connectorsLeftOut).toBe(2);
    expect(out.text).not.toContain('-->');
  });

  test('the text the browser test expects from the engine parses', async () => {
    // Kept equal to the expected text in tests/e2e/diagrams_mermaid.spec.ts.
    await parses('flowchart LR\n  n_start(("Start"))\n  subgraph g_payments["Payments"]\n    n_charge_card("Charge card")\n    n_paid{"Paid?"}\n  end\n  n_orders[("Orders")]\n  n_start --> n_charge_card\n  n_charge_card -.->|"then"| n_paid\n  n_paid --> n_orders\n');
  });
});
