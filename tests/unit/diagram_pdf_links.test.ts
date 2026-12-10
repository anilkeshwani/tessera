import { describe, expect, it } from 'vitest';
import { buildPdf } from '@/features/diagrams/pdf';

const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);

describe('diagram PDF writer', () => {
  it('adds a link annotation per link with the rect flipped into PDF space', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const pdf = text(buildPdf([
      { jpeg, width: 400, height: 200, links: [{ x: 40, y: 20, width: 80, height: 40, href: 'https://example.org/a(b)' }] },
      { jpeg, width: 100, height: 100 },
    ]));
    expect(pdf).toContain('/Annots [9 0 R]');
    expect(pdf).toContain('/Rect [30 105 90 135]');
    expect(pdf).toContain('/URI (https://example.org/a\\(b\\))');
    expect(pdf.match(/\/Type \/Page /g)).toHaveLength(2);
  });

  it('keeps every cross-reference offset pointing at its object', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const pdf = text(buildPdf([{ jpeg, width: 10, height: 10, links: [{ x: 0, y: 0, width: 5, height: 5, href: 'mailto:a@example.org' }] }]));
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    const rows = pdf.slice(xref).split('\n').slice(3).filter((r) => / 00000 n $/.test(r));
    expect(rows).toHaveLength(6);
    rows.forEach((row, i) => expect(pdf.slice(Number(row.slice(0, 10)))).toMatch(new RegExp(`^${i + 1} 0 obj`)));
  });
});
