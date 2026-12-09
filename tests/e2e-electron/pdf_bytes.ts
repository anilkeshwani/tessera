import { inflateSync } from 'node:zlib';

/** Text of a PDF with every Flate stream inflated, for checking operators and annotations. */
export function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes);
  const latin = raw.toString('latin1');
  let out = latin;
  const re = /stream\r?\n/g;
  for (let m = re.exec(latin); m; m = re.exec(latin)) {
    const start = m.index + m[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    const head = latin.slice(Math.max(0, m.index - 400), m.index);
    if (!/\/FlateDecode/.test(head.slice(head.lastIndexOf('<<')))) continue;
    try {
      out += '\n' + inflateSync(raw.subarray(start, end)).toString('latin1');
    } catch {
      // A stream that is not plain Flate (an image) is skipped.
    }
  }
  return out;
}

/** Counts text-showing operators (Tj, TJ) inside BT ... ET blocks. */
export const textOps = (text: string): number => (text.match(/\bBT\b[\s\S]*?\bET\b/g) ?? []).join('\n').match(/\bT[jJ]\b/g)?.length ?? 0;

export const linkUris = (text: string): string[] => [...text.matchAll(/\/URI\s*\(([^)]*)\)/g)].map((m) => m[1]);
