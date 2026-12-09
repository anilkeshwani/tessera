import { readDiagram } from '../../src/features/diagrams/model/reader';
import type { ExportOptions } from '../../src/features/diagrams/protocol';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const PIPELINE = `<mxfile><diagram id="pipeline" name="Pipeline"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="input" value="Input queue" vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell>
  <UserObject id="output" label="Output store" link="https://example.org/store"><mxCell vertex="1" parent="1"><mxGeometry x="240" y="40" width="120" height="60" as="geometry"/></mxCell></UserObject>
  <mxCell id="link" edge="1" parent="1" source="input" target="output"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

test.describe('diagram export', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test.beforeEach(async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Pipeline export.drawio': PIPELINE });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Pipeline export.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
  });

  for (const theme of ['light', 'dark'] as const) {
    test(`exports a valid SVG with optional diagram XML in ${theme} mode`, async ({ app: page }) => {
      const stage = page.locator('.dg-stage');
      for (const embed of [false, true]) {
        const svg = await stage.evaluate(async (el: HTMLElement & { dgSession: DiagramSession }, opts: ExportOptions) => {
          const text = await el.dgSession.engine.call('exportDiagram', opts);
          const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
          if (doc.querySelector('parsererror')) throw new Error('SVG export contains invalid XML');
          const root = doc.documentElement;
          return {
            name: root.localName,
            namespace: root.namespaceURI,
            width: parseFloat(root.getAttribute('width') ?? ''),
            height: parseFloat(root.getAttribute('height') ?? ''),
            viewBox: (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number),
            labels: root.textContent,
            content: root.getAttribute('content'),
          };
        }, { format: 'svg', border: 12, embed, theme } satisfies ExportOptions);

        expect(svg.name).toBe('svg');
        expect(svg.namespace).toBe('http://www.w3.org/2000/svg');
        expect(svg.width).toBeGreaterThan(0);
        expect(svg.height).toBeGreaterThan(0);
        expect(svg.viewBox).toHaveLength(4);
        expect(svg.viewBox.every(Number.isFinite)).toBe(true);
        expect(svg.viewBox[2]).toBeGreaterThan(0);
        expect(svg.viewBox[3]).toBeGreaterThan(0);
        expect(svg.labels).toContain('Input queue');
        expect(svg.labels).toContain('Output store');
        if (embed) {
          expect(svg.content).toContain('<mxfile');
          const doc = readDiagram(svg.content!);
          if ('error' in doc) throw new Error(doc.error);
          expect(doc.pages[0].cells).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'input', labelRaw: 'Input queue', kind: 'vertex' }),
            expect.objectContaining({ id: 'output', labelRaw: 'Output store', kind: 'vertex' }),
            expect.objectContaining({ kind: 'edge', sourceId: 'input', targetId: 'output' }),
          ]));
        } else {
          expect(svg.content).toBeNull();
        }
      }
    });

    test(`exports decodable PNGs with default and transparent backgrounds in ${theme} mode`, async ({ app: page }) => {
      const stage = page.locator('.dg-stage');
      for (const transparent of [undefined, true]) {
        const png = await stage.evaluate(async (el: HTMLElement & { dgSession: DiagramSession }, opts: ExportOptions) => {
          const url = await el.dgSession.engine.call('exportPng', opts);
          const bytes = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0));
          const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          try {
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            const ctx = canvas.getContext('2d')!;
            ctx.drawImage(bitmap, 0, 0);
            return { width: bitmap.width, height: bitmap.height, alpha: ctx.getImageData(0, 0, 1, 1).data[3] };
          } finally {
            bitmap.close();
          }
        }, { format: 'png', scale: 1, border: 12, transparent, theme } satisfies ExportOptions);

        expect(png.width).toBeGreaterThan(50);
        expect(png.height).toBeGreaterThan(50);
        expect(png.alpha).toBe(transparent ? 0 : 255);
      }
    });
  }

  test('PDF pages carry clickable areas over linked shapes', async ({ app: page }) => {
    const stage = page.locator('.dg-stage');
    const opts = { format: 'png', scale: 2, border: 12, theme: 'light' } satisfies ExportOptions;
    const { links, width, height } = await stage.evaluate(async (el: HTMLElement & { dgSession: DiagramSession }, opts: ExportOptions) => {
      const url = await el.dgSession.engine.call('exportPng', opts);
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      const out = { links: await el.dgSession.engine.call('exportLinks', opts), width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return out;
    }, opts);
    expect(links).toHaveLength(1);
    const [l] = links;
    expect(l.href).toBe('https://example.org/store');
    // The linked shape is the rightmost one, 120 by 60 at scale 2, inside a border of 12 times 2.
    expect(l.width).toBeCloseTo(240, 0);
    expect(l.height).toBeCloseTo(120, 0);
    expect(Math.abs(l.x + l.width - (width - 24))).toBeLessThanOrEqual(4);
    expect(Math.abs(l.y - 24)).toBeLessThanOrEqual(4);
    expect(height).toBeGreaterThan(l.y + l.height);
  });
});

const PRIVATE = `<mxfile><diagram id="one" name="One"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="hidden" value="Hidden layer" parent="0" visible="0"/>
  <UserObject id="picked" label="Picked" link="https://example.org/picked"><mxCell vertex="1" parent="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell></UserObject>
  <UserObject id="outside" label="Outside" link="https://example.org/outside"><mxCell vertex="1" parent="1"><mxGeometry x="400" y="40" width="120" height="60" as="geometry"/></mxCell></UserObject>
  <UserObject id="secret" label="Secret" link="https://example.org/secret"><mxCell vertex="1" parent="hidden"><mxGeometry x="60" y="50" width="80" height="40" as="geometry"/></mxCell></UserObject>
</root></mxGraphModel></diagram><diagram id="two" name="Two"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="far" value="Second page" vertex="1" parent="1"><mxGeometry x="0" y="0" width="80" height="40" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

test.describe('diagram export of a selection', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('carries no links or shapes from outside the selection or on hidden layers', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Private.drawio': PRIVATE });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Private.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    const frame = page.frames().find((f) => f.url().includes('frame.html'))!;
    await frame.evaluate(() => { const d = (window as unknown as { __dg: { graph: { setSelectionCell(c: unknown): void; model: { getCell(id: string): unknown } } } }).__dg; d.graph.setSelectionCell(d.graph.model.getCell('picked')); });
    const stage = page.locator('.dg-stage');
    const out = await stage.evaluate(async (el: HTMLElement & { dgSession: DiagramSession }) => {
      const e = el.dgSession.engine;
      const sel = { selection: true, border: 12, scale: 1, embed: true, theme: 'light' } as const;
      const png = await e.call('exportPng', { ...sel, format: 'png' });
      const chunk = atob(png.slice(png.indexOf(',') + 1));
      // Read the tEXt chunk by its length field: its CRC bytes can be printable and must not join the text.
      const tag = chunk.indexOf('tEXtmxfile');
      const size = [0, 1, 2, 3].reduce((n, i) => n * 256 + chunk.charCodeAt(tag - 4 + i), 0);
      const text = chunk.slice(tag + 4 + 'mxfile'.length + 1, tag + 4 + size);
      return {
        selectionLinks: (await e.call('exportLinks', { ...sel, format: 'png' })).map((l) => l.href),
        pageLinks: (await e.call('exportLinks', { format: 'png', border: 12, scale: 1 })).map((l) => l.href),
        svgDrawn: (await e.call('exportDiagram', { ...sel, embed: false, format: 'svg' })).replace(/ content="[^"]*"/, ''),
        pngWidth: await new Promise<number>((resolve) => { const i = new Image(); i.onload = () => resolve(i.naturalWidth); i.src = png; }),
        svgContent: new DOMParser().parseFromString(await e.call('exportDiagram', { ...sel, format: 'svg' }), 'image/svg+xml').documentElement.getAttribute('content')!,
        pngText: decodeURIComponent(text),
      };
    });
    expect(out.selectionLinks).toEqual(['https://example.org/picked']);
    // The drawing itself, not only the embedded copy, holds the selection alone.
    expect(out.svgDrawn).toContain('Picked');
    expect(out.svgDrawn.match(/.{0,80}(Outside|Secret|outside).{0,30}/g)).toBeNull();
    expect(out.pngWidth).toBeLessThan(200);
    expect(out.pageLinks).toEqual(['https://example.org/picked', 'https://example.org/outside']);
    for (const embedded of [out.svgContent, out.pngText]) {
      const doc = readDiagram(embedded);
      if ('error' in doc) throw new Error(doc.error);
      const labels = doc.pages.flatMap((p) => p.cells).map((c) => c.labelRaw).filter(Boolean);
      expect(labels).toEqual(['Picked']);
    }
  });
});

