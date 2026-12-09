/**
 * A minimal PDF writer: one page per image, each a JPEG drawn at its natural size in points.
 * Tessera has no PDF library, and a raster page keeps labels exactly as drawn. Text in the PDF is
 * therefore not selectable; the SVG export keeps it as text. Links become clickable areas.
 */
export interface PdfImage {
  jpeg: Uint8Array;
  width: number;
  height: number;
  /** In image pixels, top left origin. */
  links?: { x: number; y: number; width: number; height: number; href: string }[];
}

const pdfString = (text: string) => '(' + text.replace(/[\\()]/g, (c) => '\\' + c).replace(/[^\x20-\x7e]/g, (c) => encodeURI(c)) + ')';

export function buildPdf(input: PdfImage[]): Uint8Array {
  const images = input.map((img) => ({ ...img, links: (img.links ?? []).filter((l) => pdfLinkAllowed(l.href)) }));
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (chunk: string | Uint8Array) => {
    const bytes = typeof chunk === 'string' ? enc.encode(chunk) : chunk;
    parts.push(bytes);
    length += bytes.length;
  };
  const obj = (n: number, body: () => void) => {
    offsets[n] = length;
    push(`${n} 0 obj\n`);
    body();
    push('\nendobj\n');
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const pageIds = images.map((_, i) => 3 + i * 3);
  const linkBase = 3 + images.length * 3;
  const linkIds: number[][] = [];
  let nextLink = linkBase;
  for (const img of images) linkIds.push((img.links ?? []).map(() => nextLink++));
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${images.length} >>`));
  images.forEach((img, i) => {
    const page = 3 + i * 3;
    // 96 CSS pixels per inch, 72 points per inch.
    const w = +(img.width * 0.75).toFixed(2);
    const h = +(img.height * 0.75).toFixed(2);
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    const annots = linkIds[i].length ? ` /Annots [${linkIds[i].map((id) => `${id} 0 R`).join(' ')}]` : '';
    obj(page, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${page + 2} 0 R >> >> /Contents ${page + 1} 0 R${annots} >>`));
    obj(page + 1, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
    obj(page + 2, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.jpeg.length} >>\nstream\n`);
      push(img.jpeg);
      push('\nendstream');
    });
  });
  images.forEach((img, i) => {
    const kx = 0.75;
    const h = +(img.height * 0.75).toFixed(2);
    (img.links ?? []).forEach((l, j) => {
      const rect = [l.x * kx, h - (l.y + l.height) * kx, (l.x + l.width) * kx, h - l.y * kx].map((v) => +v.toFixed(2));
      obj(linkIds[i][j], () => push(`<< /Type /Annot /Subtype /Link /Rect [${rect.join(' ')}] /Border [0 0 0] /A << /S /URI /URI ${pdfString(l.href)} >> >>`));
    });
  });
  const count = nextLink;
  const xref = length;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let n = 1; n < count; n++) table += `${String(offsets[n]).padStart(10, '0')} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Converts a PNG data URL to JPEG bytes over a white background (JPEG has no alpha). */
export async function pngToJpeg(dataUrl: string, quality = 0.92): Promise<PdfImage> {
  // The URL comes from the frame: only an inline PNG may become an image in the app.
  if (typeof dataUrl !== 'string' || !/^data:image\/png;base64,[A-Za-z0-9+/=]*$/.test(dataUrl)) throw new Error('The page image is not a PNG.');
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the page.'))), 'image/jpeg', quality));
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
}

/** Links the PDF may carry: web and mail addresses only, checked again here because the frame supplied them. */
export function pdfLinkAllowed(href: unknown): boolean {
  if (typeof href !== 'string') return false;
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(href.trim()).protocol);
  } catch {
    return false;
  }
}
