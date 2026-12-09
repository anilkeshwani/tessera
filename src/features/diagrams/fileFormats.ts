/**
 * File kinds the diagram editor opens. Plain diagram files hold mxfile XML (`.drawio`, `.dio`,
 * `.drawio.xml`); editable images hold the same XML inside an SVG `content` attribute
 * (`.drawio.svg`) or a PNG text chunk (`.drawio.png`), so other apps show them as pictures.
 */
export type DiagramFileFormat = 'xml' | 'svg' | 'png';

export const DIAGRAM_EXTENSIONS = ['drawio', 'dio'] as const;

export function isDiagramPath(path: string): boolean {
  return /\.(drawio|dio)$|\.drawio\.(xml|svg|png)$/i.test(path);
}

export function fileFormat(path: string): DiagramFileFormat {
  const p = path.toLowerCase();
  if (p.endsWith('.drawio.svg')) return 'svg';
  if (p.endsWith('.drawio.png')) return 'png';
  return 'xml';
}

export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
