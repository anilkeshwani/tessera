import { buildPrintHtml, checkedExportHtml, checkedSvgFile, paperInches } from '../../src/features/diagrams/printDocument';
import type { DiagramSession } from '../../src/features/diagrams/session';
import { boot, expect, seed, test } from './panes_harness';

const DIAGRAM = `<mxfile>
<diagram id="first" name="Front"><mxGraphModel page="1" pageWidth="850" pageHeight="1100"><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="hidden" parent="0" value="Hidden layer" visible="0"/>
  <UserObject id="picked" label="Picked shape" link="https://example.org/picked"><mxCell vertex="1" parent="1" style="html=1;"><mxGeometry x="40" y="40" width="120" height="60" as="geometry"/></mxCell></UserObject>
  <mxCell id="other" value="Unpicked shape" vertex="1" parent="1"><mxGeometry x="240" y="40" width="120" height="60" as="geometry"/></mxCell>
  <mxCell id="secret" value="Hidden shape" vertex="1" parent="hidden"><mxGeometry x="70" y="60" width="100" height="50" as="geometry"/></mxCell>
</root></mxGraphModel></diagram>
<diagram id="second" name="Back"><mxGraphModel><root>
  <mxCell id="0"/><mxCell id="1" parent="0"/>
  <mxCell id="back" value="Second page shape" vertex="1" parent="1"><mxGeometry width="80" height="40" as="geometry"/></mxCell>
</root></mxGraphModel></diagram>
</mxfile>`;

test.describe('diagram image and print exports', () => {
  test.skip(({ isMobile }) => !!isMobile, 'desktop only');

  test('exports images, offline HTML and the selected shape', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Print sample.drawio': DIAGRAM });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Print sample.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });

    type Frame = { __dg: { graph: { setSelectionCell(cell: unknown): void; model: { getCell(id: string): unknown } } } };
    const frame = page.frames().find((candidate) => candidate.url().includes('frame.html'))!;
    await frame.evaluate(() => {
      const { graph } = (window as unknown as Frame).__dg;
      graph.setSelectionCell(graph.model.getCell('picked'));
    });
    const result = await page.locator('.dg-stage').evaluate(async (el: HTMLElement & { dgSession: DiagramSession }) => {
      const { engine } = el.dgSession;
      const pngOptions = { quality: 0.75, scale: 1, selection: true, theme: 'light' } as const;
      const jpeg = await engine.call('exportImage', { ...pngOptions, format: 'jpeg' });
      const webp = await engine.call('exportImage', { ...pngOptions, format: 'webp' });
      const html = await engine.call('exportHtml', { theme: 'light' });
      const print = await engine.call('printPages', { scope: 'selection', fit: true, background: false, theme: 'light' });
      const text = await engine.call('clipboardData', 'text');
      return { jpeg, webp, html, print, text };
    });

    expect(result.jpeg).toMatch(/^data:image\/jpeg;base64,/);
    expect(result.webp).toMatch(/^data:image\/webp;base64,/);
    expect(result.html.match(/<svg\b/g)).toHaveLength(2);
    expect(result.html).not.toMatch(/<script/i);
    expect(result.html).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:">`);
    expect(checkedExportHtml(result.html)).toBe(result.html);
    expect(result.html).not.toContain('Hidden shape');
    expect(result.print.pages).toHaveLength(1);
    expect(result.print.pages[0].svg).toContain('Picked shape');
    expect(result.print.pages[0].svg).not.toMatch(/Unpicked shape|Hidden shape|Second page shape/);
    expect(result.print.pages[0].links.map((link) => link.href)).toEqual(['https://example.org/picked']);
    expect(paperInches(result.print.paper, false)).toEqual({ width: 8.5, height: 11 });
    expect(buildPrintHtml(result.print.pages, { paper: result.print.paper, fit: true, landscape: false, margins: 24 })).toContain('https://example.org/picked');
    expect(result.text).toBe('Picked shape');
  });

  test('an SVG export with formatted labels passes the app check', async ({ app: page }) => {
    await boot(page);
    await seed(page, { 'Svg sample.drawio': DIAGRAM.replace('value="Unpicked shape"', 'value="&lt;b&gt;Bold&lt;/b&gt; label" style="html=1;whiteSpace=wrap;"') });
    await page.evaluate(() => window.__tessera!.workspace.openFile('Svg sample.drawio'));
    await expect(page.locator('.dg-rail')).toBeVisible({ timeout: 30_000 });
    const svg = await page.locator('.dg-stage').evaluate((el: HTMLElement & { dgSession: DiagramSession }) =>
      el.dgSession.engine.call('exportDiagram', { format: 'svg', embed: true, border: 12, scale: 1, theme: 'light' }));
    expect(svg).toContain('Bold');
    // The check ExportDialog runs before writing the file.
    expect(checkedSvgFile(svg)).toBe(svg);
    for (const bad of [svg.replace('<svg', '<svg onload="x()"'), svg.replace('</svg>', '<script>x()</script></svg>'),
      svg.replace('</svg>', '<image href="https://example.org/t.png"/></svg>')]) {
      expect(() => checkedSvgFile(bad)).toThrow();
    }
  });
});
