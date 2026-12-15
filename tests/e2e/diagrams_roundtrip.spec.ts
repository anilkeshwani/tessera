import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { diffDiagrams } from '../../src/features/diagrams/model/diff';
import { readDiagram, type DiagramCell, type DiagramDoc } from '../../src/features/diagrams/model/reader';
import { demoVaultFiles } from '../../src/platform/demoVault';
import { boot, expect, seed, test } from './panes_harness';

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

  test('each demo diagram opens, renders without console errors and round trips', async ({ app: page }) => {
    // Opening, saving and rendering each of the six diagrams took 3 to 6 s on CI runners.
    test.setTimeout(90_000);
    const demo = demoVaultFiles(new Date('2026-12-01T10:00:00Z'));
    const files = Object.fromEntries(Object.entries(demo).filter(([p]) => p.endsWith('.drawio')).map(([p, x]) => [p, x as string]));
    expect(Object.keys(files).length).toBeGreaterThanOrEqual(6);
    const errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (err) => errors.push(err.message));
    await boot(page);
    await seed(page, files);
    for (const [path, xml] of Object.entries(files)) {
      const doc = readDiagram(xml);
      if ('error' in doc) throw new Error(`${path}: ${doc.error}`);
      // Every linked shape points at a note the demo vault has.
      for (const c of doc.pages.flatMap((p) => p.cells)) {
        const m = /^\[\[([^\]#|]+)/.exec(c.link ?? '');
        if (m) expect(Object.keys(demo).some((p) => p.endsWith(`/${m[1]}.md`)), `${path} links ${m[1]}`).toBe(true);
      }
      await page.evaluate((p) => window.__tessera!.workspace.openFile(p), path);
      await expect(page.locator('.dg-stage:visible')).toHaveCount(1, { timeout: 30_000 });
      const res = await page.evaluate(async () => {
        const st = [...document.querySelectorAll<HTMLElement>('.dg-stage')].find((el) => el.offsetParent) as HTMLElement & { dgSession: { loaded(): boolean; engine: { call(m: string, ...a: unknown[]): Promise<unknown> } } };
        for (let i = 0; i < 100 && !st.dgSession.loaded(); i++) await new Promise((r) => setTimeout(r, 100));
        const saved = (await st.dgSession.engine.call('getXml')) as string;
        const out = (await st.dgSession.engine.call('renderSvg', saved, { page: 0, dark: false })) as { svg: string; width: number };
        return { saved, svg: out.svg, width: out.width };
      });
      expect(res.svg.length, path).toBeGreaterThan(2000);
      expect(res.width, path).toBeGreaterThan(300);
      expect(model(readDiagram(res.saved)), path).toEqual(model(doc));
    }
    expect(errors).toEqual([]);
  });
});
