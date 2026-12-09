import { describe, expect, it } from 'vitest';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildPageText, findAll, quoteAt } from '@/features/pdf/anchor';
import { DEMO_ANNOTATIONS, DEMO_GEOMETRY, demoPdfBytes, demoPdfFiles, DEMO_SIDECAR_PATH } from '@/features/pdf/demo';
import { rectsForRange, type GeoItem } from '@/features/pdf/geometry';
import { parseSidecar, type Rect } from '@/features/pdf/sidecar';

const round = (r: Rect): Rect => r.map((v) => Math.round(v * 100) / 100) as Rect;

/** Recomputes each demo annotation's anchor from the generated PDF, as the reader would on selection. */
async function geometry() {
  const doc = await pdfjs.getDocument({ data: demoPdfBytes(), verbosity: 0, useSystemFonts: false }).promise;
  const out: typeof DEMO_GEOMETRY = {};
  for (const a of DEMO_ANNOTATIONS) {
    const tc = await (await doc.getPage(a.page)).getTextContent();
    const items = tc.items.filter((i) => 'str' in i) as unknown as (GeoItem & { hasEOL: boolean })[];
    const pt = buildPageText(tc.items as { str?: string; hasEOL?: boolean }[]);
    if (a.quote) {
      const [start, end] = findAll(pt.text, a.quote.exact, { matchCase: true })[0];
      out[a.id] = { chars: [start, end], quote: quoteAt(pt.text, start, end), rects: rectsForRange(items, pt, start, end).map(round) };
    } else {
      // The chart's frame sits 16 points above its caption and is 300 by 150 points.
      const caption = items.find((i) => i.str === `Figure ${a.page}`)!;
      const bottom = caption.transform[5] + 16;
      out[a.id] = { rects: [round([66, bottom - 22, 378, bottom + 156])] };
    }
  }
  await doc.loadingTask.destroy();
  return out;
}

describe('demo PDF', () => {
  it('stores anchors that match the generated file', async () => {
    const computed = await geometry();
    if (process.env.UPDATE_DEMO) console.log(JSON.stringify(computed));
    expect(DEMO_GEOMETRY).toEqual(computed);
  });

  it('writes a sidecar that parses back to the demo annotations', () => {
    const files = demoPdfFiles();
    const side = parseSidecar(files[DEMO_SIDECAR_PATH] as string);
    expect(side.annotations.map((a) => a.id).sort()).toEqual(DEMO_ANNOTATIONS.map((a) => a.id).sort());
    expect(side.annotations.every((a) => a.rects.length > 0)).toBe(true);
  });
});
