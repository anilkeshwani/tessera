import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { describeCell, describeChange, diffDiagrams, filterLayout, type Change } from '@/features/diagrams/model/diff';
import { readDiagram, type DiagramDoc } from '@/features/diagrams/model/reader';

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/diagrams/diff/${name}.drawio`, import.meta.url), 'utf8');
}

function read(xml: string): DiagramDoc {
  const doc = readDiagram(xml);
  if ('error' in doc) throw new Error(doc.message);
  return doc;
}

function compressFirstPage(xml: string): string {
  return xml.replace(/<mxGraphModel\b[^>]*>[\s\S]*?<\/mxGraphModel>/, (model) =>
    deflateRawSync(Buffer.from(encodeURIComponent(model))).toString('base64'));
}

function graph(cells: string): string {
  return `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells}</root></mxGraphModel>`;
}

const servicesBefore = fixture('services-before');
const servicesAfter = fixture('services-after');
const copiesBefore = fixture('copies-before');
const copiesAfter = fixture('copies-after');
const duplicateCells = fixture('duplicate-cells');

function changeLists(doc: ReturnType<typeof diffDiagrams>) {
  return doc.pages.map((page) => page.cells.map(({ cellId, changes }) => [cellId, changes]));
}

describe('diagram diff', () => {
  it('matches duplicate page names by id and reports exact cell changes across encodings', () => {
    const before = read(compressFirstPage(servicesBefore));
    const after = read(compressFirstPage(servicesAfter));
    expect(before.pages.map((page) => page.compressed)).toEqual([true, false]);

    const diff = diffDiagrams(before, after);
    const expected: [string, Change[]][] = [
      ['notes', [{ type: 'restacked', layout: false }]],
      ['group', [{ type: 'moved', layout: true }]],
      ['port', [{ type: 'moved', layout: true }]],
      ['auth', [{ type: 'formatting', layout: false }]],
      ['route', [
        { type: 'restyled', layout: false, entries: [{ key: 'exitX', from: '0.25', to: '0.75' }] },
        { type: 'reconnected', layout: false, end: 'source', fromId: 'auth', toId: 'auth',
          fromLabel: 'Auth', toLabel: 'Auth', attachment: true },
        { type: 'reconnected', layout: false, end: 'target', fromId: 'cache', toId: 'database',
          fromLabel: 'Cache', toLabel: 'Database' },
        { type: 'relabeled', layout: false, labelCellId: 'route-label', from: 'read', to: 'write' },
        { type: 'labelMoved', layout: true, labelCellId: 'route-label' },
      ]],
      ['backup', [{ type: 'labelMoved', layout: true }]],
      ['queue', [{ type: 'properties', layout: false, entries: [{ name: 'owner', from: 'Platform', to: 'Infrastructure' }] }]],
      ['search', [{ type: 'properties', layout: false, entries: [], childXml: true }]],
      ['back', [{ type: 'restacked', layout: false }]],
      ['inserted', [{ type: 'added', layout: false }]],
      ['status', [{ type: 'restyled', layout: false, entries: [
        { key: 'ellipse', from: true, to: null },
        { key: 'fillColor', from: '#dae8fc', to: '#d5e8d4' },
        { key: 'roundedBox', from: null, to: true },
      ] }]],
      ['deleted', [{ type: 'removed', layout: false }]],
    ];

    expect(diff.pages.map(({ cells, ...page }) => page)).toEqual([
      {
        key: 'notes-page', oldIndex: 1, newIndex: 0, oldName: 'Revision', newName: 'Revision',
        status: 'matched', renamed: false, moved: true, changes: [], replacedCopies: false,
      },
      {
        key: 'services', oldIndex: 0, newIndex: 1, oldName: 'Revision', newName: 'Production',
        status: 'matched', renamed: true, moved: true, replacedCopies: false,
        changes: [{ type: 'pageSettings', layout: true, entries: [{ name: 'grid', from: '1', to: '0' }] }],
      },
    ]);
    expect(changeLists(diff)).toEqual([[], expected]);
    expect(diff.summary).toEqual({ added: 1, removed: 1, changed: 7, layout: 3 });
    const hidden = filterLayout(diff, true);
    expect(hidden.hidden).toBe(4);
    expect(hidden.pages[1].changes).toEqual([]);
    expect(hidden.pages.map((page) => page.cells.map(({ cellId, changes }) => [cellId, changes])))
      .toEqual([[], expected.filter(([id]) => !['group', 'port', 'backup'].includes(id))]);
    expect(filterLayout(diff, false)).toEqual({ pages: diff.pages, hidden: 0 });
    expect(JSON.parse(JSON.stringify(diff))).toEqual(diff);

    const cells = new Map(diff.pages[1].cells.map((cell) => [cell.cellId, cell]));
    expect(describeCell(cells.get('route')!)).toBe('Connector: Auth to Database');
    expect(describeCell(cells.get('notes')!)).toBe('Layer: Notes');
    expect(describeCell(cells.get('queue')!)).toBe('Shape: Queue');
    expect(describeCell(cells.get('port')!)).toBe('Shape');
    expect(cells.get('route')!.changes.map(describeChange)).toEqual([
      'Restyled: exitX 0.25 to 0.75',
      'Reconnected: source attachment changed on Auth',
      'Reconnected: target was Cache',
      "Relabeled: 'read' to 'write'",
      'Label moved',
    ]);
    expect(diff.pages[1].changes.map(describeChange)).toEqual(['Page settings changed: grid 1 to 0']);
  });

  it('matches a bare model to a single page and counts replaced labels with multiplicity', () => {
    const before = read(copiesBefore);
    const diff = diffDiagrams(before, read(copiesAfter));
    expect(diff.pages[0]).toMatchObject({ key: 'fresh-page', status: 'matched', replacedCopies: true });
    expect(changeLists(diff)).toEqual([[
      ...['new-a', 'new-b', 'new-c'].map((id) => [id, [{ type: 'added', layout: false }]]),
      ...['old-a', 'old-b', 'old-c'].map((id) => [id, [{ type: 'removed', layout: false }]]),
    ]]);
    expect(diff.summary).toEqual({ added: 3, removed: 3, changed: 0, layout: 0 });
    expect(filterLayout(diff, true)).toEqual({ pages: diff.pages, hidden: 0 });
    expect(diffDiagrams(before, read(copiesAfter.replace('value="Queue"', 'value="Pasted"'))).pages[0].replacedCopies)
      .toBe(false);
  });

  it('flags duplicate ids on either side for the text diff', () => {
    const before = read(copiesBefore);
    const ambiguous = read(duplicateCells);
    const fallback = { pages: [], summary: { added: 0, removed: 0, changed: 0, layout: 0 }, ambiguous: true };
    expect(diffDiagrams(before, ambiguous)).toEqual(fallback);
    expect(diffDiagrams(ambiguous, before)).toEqual(fallback);
  });

  it.each([
    ['services-before', compressFirstPage(servicesBefore)], ['services-after', compressFirstPage(servicesAfter)],
    ['copies-before', copiesBefore], ['copies-after', copiesAfter], ['duplicate-cells', duplicateCells],
    ['engine round-trip fixture', readFileSync(new URL('../fixtures/diagrams/roundtrip.drawio', import.meta.url), 'utf8')],
  ])('reports no changes when comparing %s with a separate read of itself', (_name, xml) => {
    const diff = diffDiagrams(read(xml), read(xml));
    expect(diff.pages.every((page) => page.status === 'matched' && !page.renamed && !page.moved
      && !page.changes.length && !page.cells.length && !page.replacedCopies)).toBe(true);
    expect(diff.summary).toEqual({ added: 0, removed: 0, changed: 0, layout: 0 });
    expect(filterLayout(diff, true).hidden).toBe(0);
  });

  it('ignores compression, viewport and XML offsets when the decoded diagram is unchanged', () => {
    const rewritten = compressFirstPage(servicesBefore.replace('dx="10"', 'dx="900" dy="20"'));
    const diff = diffDiagrams(read(servicesBefore), read(rewritten));
    expect(changeLists(diff)).toEqual([[], []]);
    expect(diff.pages.map((page) => page.changes)).toEqual([[], []]);
  });

  it('lists added pages first in new-file order, then removed pages', () => {
    const page = (id: string) => `<diagram id="${id}" name="${id}">${graph('')}</diagram>`;
    const before = read(`<mxfile>${page('removed')}${page('retained')}</mxfile>`);
    const after = read(`<mxfile>${page('added')}${page('retained')}</mxfile>`);
    expect(diffDiagrams(before, after).pages.map(({ key, oldIndex, newIndex, status, moved }) =>
      [key, oldIndex, newIndex, status, moved])).toEqual([
      ['added', null, 0, 'added', false],
      ['retained', 1, 1, 'matched', false],
      ['removed', 0, null, 'removed', false],
    ]);
  });

  it('reports all changes on a cell and keeps mixed changes visible', () => {
    const before = read(graph(`
      <mxCell id="layer" parent="0" value="Notes"/>
      <mxCell id="shape" parent="1" value="Auth" vertex="1" visible="0" connectable="0" collapsed="1">
        <mxGeometry x="1" y="5" width="10"><mxRectangle as="alternateBounds" width="2"/></mxGeometry>
      </mxCell>
      <mxCell id="edge" parent="1" edge="1">
        <mxGeometry relative="1"><mxPoint as="targetPoint" x="20"/></mxGeometry>
      </mxCell>
      <mxCell id="label" parent="edge" value="Edge label" vertex="1"/>
    `));
    const after = read(graph(`
      <mxCell id="layer" parent="0" value="Notes"/>
      <mxCell id="shape" parent="layer" value="Auth service" vertex="1">
        <mxGeometry x="1.5" y="6" width="10"><mxRectangle as="alternateBounds" width="3"/></mxGeometry>
      </mxCell>
      <mxCell id="edge" parent="1" edge="1">
        <mxGeometry relative="1"><mxPoint as="targetPoint" x="21"/></mxGeometry>
      </mxCell>
    `));
    const diff = diffDiagrams(before, after);
    expect(changeLists(diff)).toEqual([[
      ['shape', [
        { type: 'relabeled', layout: false, from: 'Auth', to: 'Auth service' },
        { type: 'regrouped', layout: false, fromParent: '1', toParent: 'layer', labels: { from: '1', to: 'Notes' } },
        { type: 'visibility', layout: false, visible: true },
        { type: 'collapsed', layout: false, collapsed: false },
        { type: 'moved', layout: true },
        { type: 'resized', layout: true },
        { type: 'other', layout: false },
      ]],
      ['edge', [
        { type: 'rerouted', layout: true },
        { type: 'removed', layout: false, labelCellId: 'label', label: 'Edge label' },
      ]],
    ]]);
    const hidden = filterLayout(diff, true);
    expect(hidden).toEqual({ pages: diff.pages, hidden: 0 });
    expect(describeChange(diff.pages[0].cells[0].changes[0])).toBe("Relabeled: 'Auth' to 'Auth service'");
    expect(describeCell(diff.pages[0].cells[1])).toBe('Connector');
  });

  it('retains raw token order and repeated values when a per-key comparison loses information', () => {
    const before = read(graph(`
      <mxCell id="order" parent="1" style="ellipse;rounded=1" vertex="1"/>
      <mxCell id="repeat" parent="1" style="fillColor=blue;fillColor=red" vertex="1"/>
      <mxCell id="color" parent="1" style="fillColor=#dae8fc" vertex="1"/>
    `));
    const after = read(graph(`
      <mxCell id="order" parent="1" style="rounded=1;ellipse" vertex="1"/>
      <mxCell id="repeat" parent="1" style="fillColor=green;fillColor=red" vertex="1"/>
      <mxCell id="color" parent="1" style="fillColor=#d5e8d4" vertex="1"/>
    `));
    const [page] = diffDiagrams(before, after).pages;
    expect(page.cells.map((cell) => cell.changes)).toEqual([
      [{ type: 'restyled', layout: false, entries: [], raw: { from: 'ellipse;rounded=1', to: 'rounded=1;ellipse' } }],
      [{ type: 'restyled', layout: false, entries: [], raw: { from: 'fillColor=blue;fillColor=red', to: 'fillColor=green;fillColor=red' } }],
      [{ type: 'restyled', layout: false, entries: [{ key: 'fillColor', from: '#dae8fc', to: '#d5e8d4' }] }],
    ]);
    expect(describeChange(page.cells[2].changes[0])).toBe('Restyled: fillColor #dae8fc to #d5e8d4');
  });
});
