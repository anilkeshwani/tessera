// @vitest-environment happy-dom
import { describe, expect, test } from 'vitest';
import { mermaidInput } from '../../src/features/diagrams/frame/mermaidInput';
import {
  toMermaid, toMermaidProjection, type MermaidEdge, type MermaidInput, type MermaidNode, type MermaidShape,
} from '../../src/features/diagrams/mermaid/export';
import { parsePanel, planPanel } from '../../src/features/diagrams/mermaid/panel';

const node = (cellId: string, label: string, order: number, patch: Partial<MermaidNode> = {}): MermaidNode => ({
  cellId, label, order, shape: 'rect', parent: null, cx: 0, cy: order * 100, ...patch,
});
const connector = (cellId: string, source: string, target: string, patch: Partial<MermaidEdge> = {}): MermaidEdge => ({
  cellId, source, target, start: false, end: true, dashed: false, thick: false, labels: [], name: 'Auth to Cache', ...patch,
});
const input = (patch: Partial<MermaidInput> = {}): MermaidInput => ({ nodes: [], containers: [], edges: [], simplified: [], leftOut: [], ...patch });

const fixture = input({
  nodes: [node('auth', 'Auth', 0), node('cache', 'Cache', 2), node('audit', 'Audit', 3, { parent: 'ops' }), node('idle', 'Idle', 4)],
  containers: [{ cellId: 'ops', label: 'Ops', parent: null, cx: 100, cy: 100, order: 1 }],
  edges: [connector('conn', 'auth', 'cache', { labels: [''], labelCellId: 'child' })],
});
const projection = toMermaidProjection(fixture);
const plan = (text: string) => planPanel(projection, parsePanel(text));
const append = (source: string) => projection.text + source + '\n';

describe('Mermaid panel edits', () => {
  test('relabels a node, subgraph and connector label cell with literal text', () => {
    const text = projection.text
      .replace('["Auth"]', '["#lt;b#gt;#quot;auth#quot;#lt;/b#gt;<br/>code #35;lt;"]')
      .replace('["Ops"]', '["Services"]')
      .replace('-->', '-->|"A | B"|');
    expect(plan(text)).toEqual({
      ops: [
        { op: 'relabel', cellId: 'auth', text: '<b>"auth"</b>\ncode #lt;' },
        { op: 'relabel', cellId: 'ops', text: 'Services' },
        { op: 'relabel', cellId: 'child', text: 'A | B' },
      ],
      summary: 'Will relabel 3', errors: [],
    });
  });

  test('adds top-level nodes with a nearby existing endpoint and adds connectors', () => {
    expect(plan(append('db[("Database")]\njobs(["Jobs"])\nn_auth ==> db\ndb --- jobs'))).toEqual({
      ops: [
        { op: 'addNode', ref: 'db', form: 'cylinder', near: 'auth', text: 'Database' },
        { op: 'addNode', ref: 'jobs', form: 'stadium', near: null, text: 'Jobs' },
        { op: 'addEdge', source: 'auth', target: 'db', operator: '==>', text: null },
        { op: 'addEdge', source: 'db', target: 'jobs', operator: '---', text: null },
      ],
      summary: 'Will add 2 shapes and 2 connectors', errors: [],
    });
  });

  test('keeps existing cell ids distinct from references to new nodes', () => {
    const { ops } = plan(append('auth["New"]\nauth --> n_auth'));
    expect(ops).toEqual([
      { op: 'addNode', ref: '_auth', form: 'rect', near: 'auth', text: 'New' },
      { op: 'addEdge', source: '_auth', target: 'auth', operator: '-->', text: null },
    ]);
  });

  test.each([
    ['a shape', '  n_idle["Idle"]\n', 7, 'Delete on the canvas (line 7 removed the shape Idle)'],
    ['a subgraph', '  subgraph g_ops["Ops"]\n', 3, 'Delete on the canvas (line 3 removed the subgraph Ops)'],
    ['a connector', '  n_auth --> n_cache\n', 8, 'Delete on the canvas (line 8 removed the connector Auth to Cache)'],
  ])('rejects removing %s', (_kind, statement, line, message) => {
    const text = statement.includes('subgraph') ? projection.text.replace(statement, '').replace('  end\n', '') : projection.text.replace(statement, '');
    expect(plan(text)).toEqual(expect.objectContaining({ ops: [], errors: expect.arrayContaining([{ line, message }]) }));
  });

  test('reports removal when a connector still refers to a deleted shape declaration', () => {
    expect(plan(projection.text.replace('  n_auth["Auth"]\n', ''))).toMatchObject({
      ops: [], errors: [
        { line: 2, message: 'Delete on the canvas (line 2 removed the shape Auth)' },
        { line: 7, message: 'The id n_auth is not declared.' },
      ],
    });
  });

  test.each([
    ['operator', 'n_auth --- n_cache'],
    ['source', 'n_idle --> n_cache'],
    ['target', 'n_auth --> n_idle'],
    ['both endpoints', 'n_idle --> n_audit'],
    ['direction', 'n_cache --> n_auth'],
  ])('rejects changing an existing connector %s', (_kind, replacement) => {
    expect(plan(projection.text.replace('n_auth --> n_cache', replacement))).toMatchObject({
      ops: [], errors: [{ line: 8, message: 'Reconnect on the canvas' }],
    });
  });

  test.each([
    ['nested shape', '    n_audit["Audit"]', '    n_audit["Audit"]\n    new["New"]', 5, 'Add shapes inside subgraphs on the canvas.'],
    ['reparent', '  end\n  n_cache["Cache"]\n  n_idle["Idle"]', '    n_idle["Idle"]\n  end\n  n_cache["Cache"]', 5, 'Move shapes between subgraphs on the canvas.'],
    ['subgraph', '  n_idle["Idle"]', '  subgraph another["New"]\n  end\n  n_idle["Idle"]', 7, 'Add subgraphs on the canvas.'],
    ['form', 'n_auth["Auth"]', 'n_auth("Auth")', 2, 'Change the shape form on the canvas.'],
    ['header', 'flowchart TD', 'flowchart LR', 1, 'Change the flowchart direction on the canvas.'],
  ])('rejects changing %s', (_kind, from, to, line, message) => {
    expect(plan(projection.text.replace(from, to))).toMatchObject({ ops: [], errors: [{ line, message }] });
  });

  test('uses an unchanged connector line to disambiguate a parallel addition', () => {
    expect(plan(append('n_auth ---|"Second"| n_cache')).ops).toEqual([
      { op: 'addEdge', source: 'auth', target: 'cache', operator: '---', text: 'Second' },
    ]);
    expect(plan(projection.text.replace('n_auth --> n_cache', 'n_auth -->|"Edited"| n_cache\nn_auth --- n_cache'))).toMatchObject({
      ops: [], errors: [{ line: 8, message: 'Relabel the connector or add one, in separate steps' }],
    });
  });

  test('rejects oversized edits without returning the other valid operations', () => {
    expect(plan(append(`okay["Okay"]\ntoo_long["${'x'.repeat(2001)}"]`))).toMatchObject({ ops: [], errors: [{ line: 10 }] });
    expect(plan(append(`limit["${'x'.repeat(2000)}"]`)).errors).toEqual([]);
  });

  test('reordering declarations and edges and editing comments has no effect', () => {
    const text = '%% Draft\nn_auth --> n_cache\nn_idle["Idle"]\n\nflowchart TD\nn_cache["Cache"]\nsubgraph g_ops["Ops"]\nn_audit["Audit"]\nend\nn_auth["Auth"]\n';
    expect(plan(text)).toEqual({ ops: [], errors: [], summary: 'No changes to apply.' });
  });
});

describe('Mermaid panel grammar and projection', () => {
  test.each([
    ['a --> b --> a', 4], ['a & b', 4], ['a["A"] --> b', 4], ['a --> missing', 4],
    ['style a fill:red', 4], ['classDef red fill:red', 4], ['click a "url"', 4],
    ['a["Duplicate"]', 4], ['a --> b %% comment', 4], ['end', 4], ['subgraph g["Unclosed"]', 4],
  ])('rejects %s with its line number', (line, number) => {
    expect(parsePanel(`flowchart TD\na["A"]\nb["B"]\n${line}`).errors).toMatchObject([{ line: number }]);
  });

  const forms = [
    ['rect', '["Rect"]'], ['round', '("Round")'], ['circle', '(("Circle"))'], ['stadium', '(["Stadium"])'],
    ['rhombus', '{"Rhombus"}'], ['hexagon', '{{"Hexagon"}}'], ['cylinder', '[("Cylinder")]'], ['parallelogram', '[/"Parallelogram"/]'],
  ] as const satisfies ReadonlyArray<readonly [MermaidShape, string]>;
  test.each(forms)('plans and exports the %s form', (form, syntax) => {
    const empty = toMermaidProjection(input());
    const planned = planPanel(empty, parsePanel(`flowchart TD\nshape${syntax}`));
    expect(planned.errors).toEqual([]);
    expect(planned.ops).toMatchObject([{ op: 'addNode', ref: 'shape', form, near: null }]);
    const op = planned.ops[0];
    if (op.op !== 'addNode') throw new Error('Expected a new shape.');
    const projected = toMermaidProjection(input({ nodes: [node('added', op.text, 0, { shape: form })] }));
    expect(projected.text).toBe(`flowchart TD\n  n_${form}${syntax}\n`);
    expect(planPanel(projected, parsePanel(projected.text))).toMatchObject({ ops: [], errors: [] });
  });

  test('retains independent identities for inline labels, folded endpoints and parallel twins', () => {
    const data = input({
      nodes: [
        node('a', '  end <br/> " #35; #lt; | & `\nnext ', 0, { formatted: true }),
        node('b', '???', 1, { placeholders: true }),
        node('c', '???', 2, { placeholders: true }),
        node('d', 'Translated', 3, { translated: true }),
        node('empty', '', 4),
      ],
      edges: [
        connector('one', 'a', 'b'),
        connector('two', 'a', 'b'),
        connector('three', 'a', 'c', { start: true, end: false, folded: true, labels: ['one', 'two'] }),
        connector('four', 'c', 'd', { multipleLabelCells: true, translated: true }),
      ],
      omitted: { shapes: 3, connectors: 1 },
    });
    const out = toMermaidProjection(data);
    expect(out.text.split('\n').filter((line) => !line.trimStart().startsWith('%%')).join('\n')).toBe(toMermaid(data).text);
    expect(out.summaryComment).toBe('%% Not in this text: 3 shapes, 1 connector');
    expect([...out.edges.values()].map((e) => [e.cellId, e.source, e.target, e.operator])).toEqual([
      ['one', 'n_end_br_35_lt_next', 'n_1', '-->'],
      ['two', 'n_end_br_35_lt_next', 'n_1', '-->'],
      ['three', 'n_2', 'n_end_br_35_lt_next', '-->'],
      ['four', 'n_2', 'n_translated', '-->'],
    ]);
    expect([...out.readOnly.values()]).toEqual([
      ['formatted label'], ['label uses placeholders'], ['label uses placeholders'], ['translated label'],
      ['parallel connector'], ['parallel connector'], ['connector has several labels', 'connector was written reversed', 'connector has a folded endpoint'],
      ['translated label', 'connector has several labels'],
    ]);
    for (const text of [out.text, out.text.trimEnd().split('\n').reverse().join('\n')]) {
      expect(planPanel(out, parsePanel(text))).toMatchObject({ ops: [], errors: [] });
    }
    for (const [line, reasons] of out.readOnly) {
      const lines = out.text.split('\n');
      const original = lines[line - 1];
      lines[line - 1] = original.includes('"') ? original.replace(/"[^"]*"/, '"Changed"') : original.replace('-->', '-->|"Changed"|');
      expect(planPanel(out, parsePanel(lines.join('\n')))).toMatchObject({
        ops: [], errors: [{ line, message: expect.stringContaining(reasons[0]) }],
      });
    }
  });

  test('prefers the projected edge when a new line uses an existing pair in the opposite direction', () => {
    const next = plan(append('n_cache --> n_auth'));
    expect(next).toMatchObject({ ops: [{ op: 'addEdge', source: 'cache', target: 'auth', operator: '-->' }], errors: [] });
  });

  test('keeps two labels that read a shared inherited placeholder read-only', () => {
    const xml = new DOMParser().parseFromString('<data code="Shared"><object placeholders="1" placeholder="code"/><object placeholders="1" placeholder="code"/></data>', 'text/xml');
    type Cell = { id: string; children: Cell[]; value?: Element };
    const layer: Cell = { id: 'layer', children: [] };
    const root: Cell = { id: 'root', children: [layer] };
    layer.children = Array.from(xml.documentElement.children).map((value, i) => ({ id: `shape${i}`, children: [], value }));
    const graph = {
      model: {
        getRoot: () => root,
        getChildCount: (cell: Cell) => cell.children.length,
        getChildAt: (cell: Cell, index: number) => cell.children[index],
        getEdgeCount: () => 0,
        isVisible: () => true,
        isVertex: (cell: Cell) => !!cell.value,
        isEdge: () => false,
        getGeometry: () => null,
        getValue: (cell: Cell) => cell.value,
      },
      getLabel: (cell: Cell) => cell.value?.parentElement?.getAttribute('code'),
      isHtmlLabel: () => false,
      isHtmlLabelShown: () => false,
      getCellStyle: () => ({}),
      view: { getState: () => null },
    };
    const out = toMermaidProjection(mermaidInput(graph, false));
    expect(out.text).toContain('n_shared["Shared"]');
    expect(out.text).toContain('n_shared_2["Shared"]');
    expect([...out.readOnly.values()]).toEqual([['label uses placeholders'], ['label uses placeholders']]);
  });
});
