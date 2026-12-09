import { describe, expect, it } from 'vitest';
import { readDiagram } from '@/features/diagrams/model/reader';
import { isTemplateFile, mergeTemplateIndex } from '@/features/diagrams/templates/catalog';
import { tesseraTemplates } from '@/features/diagrams/templates/tessera';

describe('diagram template catalog', () => {
  it('accepts only a category and lowercase XML file name', () => {
    expect(isTemplateFile('basic/flow_chart2.xml')).toBe(true);
    for (const file of ['../flow.xml', 'basic/../flow.xml', 'basic/nested/flow.xml', 'https://example.com/basic/flow.xml',
      '/basic/flow.xml', 'basic/flow.XML', 'basic/flow.xml?raw', 'basic/flow.xml\n', 'basic/%2e%2e.xml', 'basic\\flow.xml', null]) {
      expect(isTemplateFile(file)).toBe(false);
    }
  });

  it('puts Tessera first and drops invalid and duplicate stock entries', () => {
    const flow = { title: ' Flowchart ', category: 'basic', file: 'basic/flowchart.xml', tags: 'flowchart' };
    expect(mergeTemplateIndex({
      license: 'CC-BY-4.0',
      templates: [flow, flow, { ...flow, file: '../flowchart.xml' }, { ...flow, title: ' ' }, null],
    })).toEqual([...tesseraTemplates, { ...flow, title: 'Flowchart', source: 'stock' }]);
    expect(mergeTemplateIndex(null)).toEqual(tesseraTemplates);
    expect(mergeTemplateIndex({ license: 'unknown', templates: [flow] })).toEqual(tesseraTemplates);
  });
});

describe('Tessera diagram templates', () => {
  it('has six templates', () => {
    expect(tesseraTemplates).toHaveLength(6);
  });

  it.each(tesseraTemplates)('reads $title as one plain page', ({ xml, title }) => {
    expect(xml).toMatch(/^<mxfile host="Tessera">/);
    const document = readDiagram(xml);
    if ('error' in document) throw new Error(document.message);
    expect(document.ambiguous).toBe(false);
    expect(document.pages).toHaveLength(1);
    const page = document.pages[0];
    expect(page.name).toBe(title);
    expect(page.compressed).toBe(false);
    expect(page.ambiguous).toBe(false);
    expect(page.cells.filter((cell) => cell.kind === 'vertex' || cell.kind === 'edge').length).toBeGreaterThanOrEqual(6);
  });
});
