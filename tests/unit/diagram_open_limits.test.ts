import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { diagramTooLarge } from '../../src/features/diagrams/model/openLimits';
import { pdfLinkAllowed } from '../../src/features/diagrams/pdf';
import { safeLink } from '../../src/features/diagrams/frame/sanitize';

const page = (body: string) => `<mxfile><diagram id="p" name="P">${body}</diagram></mxfile>`;
const model = (cells: string) => `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells}</root></mxGraphModel>`;

describe('diagram open limits', () => {
  it('lets an ordinary diagram through', () => {
    expect(diagramTooLarge(page(model('<mxCell id="a" value="A" vertex="1" parent="1"/>')))).toBeNull();
  });

  it('refuses a compressed page that expands past the limit', () => {
    const big = model(`<mxCell id="a" value="${'A'.repeat(2_000_000)}" vertex="1" parent="1"/>`);
    const payload = deflateRawSync(Buffer.from(encodeURIComponent(big))).toString('base64');
    expect(payload.length).toBeLessThan(20_000);
    expect(diagramTooLarge(page(payload), { maxText: 1e9, maxInflated: 1_000_000, maxCells: 1e6 })).toMatch(/expand/);
  });

  it('refuses too many cells in inline pages without parsing them', () => {
    const cells = Array.from({ length: 30 }, (_, i) => `<mxCell id="c${i}" vertex="1" parent="1"/>`).join('');
    expect(diagramTooLarge(page(model(cells)), { maxText: 1e9, maxInflated: 1e9, maxCells: 20 })).toMatch(/more than 20/);
  });

  it('leaves unparseable text to the engine', () => {
    expect(diagramTooLarge('<<<<<<< HEAD\nnot xml')).toBeNull();
  });
});

describe('links from the frame', () => {
  it('safeLink drops script and data URLs and keeps vault links', () => {
    for (const bad of ['javascript:alert(1)', ' JavaScript:alert(1)', 'vbscript:x', 'data:text/html,<script>', 'file:///etc/passwd', '//evil.example/x']) expect(safeLink(bad)).toBeNull();
    for (const good of ['https://example.org', 'mailto:a@example.org', '[[Note]]', 'Folder/Note.md', 'tessera://open?vault=x']) expect(safeLink(good)).toBe(good);
  });

  it('PDF annotations take web and mail links only', () => {
    expect(pdfLinkAllowed('https://example.org')).toBe(true);
    expect(pdfLinkAllowed('mailto:a@example.org')).toBe(true);
    for (const bad of ['javascript:alert(1)', 'tessera://x', '[[Note]]', 'Note.md', 42]) expect(pdfLinkAllowed(bad)).toBe(false);
  });
});
