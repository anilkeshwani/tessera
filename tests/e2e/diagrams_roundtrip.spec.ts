import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { diffDiagrams } from '../../src/features/diagrams/model/diff';
import { readDiagram, type DiagramCell, type DiagramDoc } from '../../src/features/diagrams/model/reader';
import { boot, expect, test } from './panes_harness';

/**
 * Round trip through the engine: a file loaded and saved without edits keeps every page, cell,
 * label, style, link, property and geometry, and keeps each page's encoding. Compared as models
 * with the shared reader, never as bytes, because the engine reformats whitespace.
 */

const compress = (modelXml: string) => Buffer.from(deflateRawSync(Buffer.from(encodeURIComponent(modelXml)))).toString('base64');

/** Replaces each inline page whose index is in `which` with its compressed form. */
function compressPages(xml: string, which: number[]): string {
  let i = 0;
  return xml.replace(/(<diagram\b[^>]*>)\s*(<mxGraphModel[\s\S]*?<\/mxGraphModel>)\s*(<\/diagram>)/g, (_m, open: string, model: string, close: string) =>
    which.includes(i++) ? `${open}${compress(model)}${close}` : `${open}${model}${close}`);
}

function comparable(c: DiagramCell) {
  const g = c.geometry;
  return {
    id: c.id, parentId: c.parentId, index: c.index, kind: c.kind, isLayer: c.isLayer, labelRaw: c.labelRaw, wrapperName: c.wrapperName, attrs: c.attrs,
    styleTokens: c.styleTokens, sourceId: c.sourceId, targetId: c.targetId, visible: c.visible, collapsed: c.collapsed, connectable: c.connectable, link: c.link,
    geometry: g && { x: g.x, y: g.y, width: g.width, height: g.height, relative: g.relative, offset: g.offset, points: g.points, sourcePoint: g.sourcePoint, targetPoint: g.targetPoint },
  };
}

function model(doc: DiagramDoc | { error: string }) {
  if ('error' in doc) throw new Error(doc.error);
  return doc.pages.map((p) => ({ id: p.id, name: p.name, compressed: p.compressed, // The engine writes cells depth first; stacking order is the sibling index, compared above.
    cells: p.cells.map(comparable).sort((a, b) => a.id.localeCompare(b.id)) }));
}

test.describe('diagram round trip', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('load and save keep the model and each page encoding', async ({ app: page }) => {
    const plain = await readFile(join(process.cwd(), 'tests/fixtures/diagrams/roundtrip.drawio'), 'utf8');
    const synthetic = await readFile(join(process.cwd(), 'tests/fixtures/diagrams/synthetic_100.drawio'), 'utf8');
    const cases: Record<string, string> = {
      plain,
      compressed: compressPages(plain, [0, 1]),
      mixed: compressPages(plain, [1]),
      synthetic,
    };
    await boot(page);
    await page.evaluate(async () => {
      if (!window.__tessera!.vault.exists('Round trip.drawio')) await window.__tessera!.vault.create('Round trip.drawio', '');
      await window.__tessera!.workspace.openFile('Round trip.drawio');
    });
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    for (const [name, xml] of Object.entries(cases)) {
      const saved = await page.evaluate(async (x) => {
        const s = (document.querySelector('.dg-stage') as HTMLElement & { dgSession: { engine: { call(m: string, ...a: unknown[]): Promise<unknown> } } }).dgSession;
        await s.engine.call('load', x, {});
        return (await s.engine.call('getXml')) as string;
      }, xml);
      const before = model(readDiagram(xml));
      const after = model(readDiagram(saved));
      expect(after, name).toEqual(before);
      expect(saved, name).toContain('host="Tessera"');
      // The differ sees no change between a file and the engine's save of it.
      const d = diffDiagrams(readDiagram(xml) as DiagramDoc, readDiagram(saved) as DiagramDoc);
      expect(d.summary, name).toEqual({ added: 0, removed: 0, changed: 0, layout: 0 });
    }
  });
});
