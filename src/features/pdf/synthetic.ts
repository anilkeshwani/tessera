// Dependency-free synthetic PDF generator for tests and the demo vault. Runs in Node and browsers.

type Rect = [number, number, number, number];

export interface SyntheticPdfOptions {
  pages: number;
  title?: string;
  /** Paragraphs drawn on page i (0-based). Default: deterministic prose under a "Section N" heading. */
  pageText?: (index: number) => string[];
  /** An entry with `uri` carries a /URI action in place of a destination. */
  outline?: { title: string; page: number; uri?: string; children?: { title: string; page: number }[] }[];
  /** Internal links use an explicit GoTo destination; `uri` links use a /URI action. Rect is in PDF points. */
  links?: ({ page: number; rect: Rect; toPage: number } | { page: number; rect: Rect; uri: string })[];
  /** Existing markup. Highlights get an /AP appearance stream (multiply blend, 0.4 opacity). */
  annotations?: { page: number; type: 'highlight' | 'text'; rect: Rect; color: [number, number, number]; contents?: string; author?: string }[];
  /** 0-based pages that get a framed bar chart below the text, captioned "Figure N" (N is the 1-based page number). */
  figures?: number[];
  /** Standard security handler, revision 3, 128-bit RC4, with this user password. */
  userPassword?: string;
}

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 72;
const WRAP_CHARS = 90;
const LEADING = 14;
const CREATION_DATE = 'D:20260101000000Z';

const VOCAB = (
  'time year people way day man thing woman life child world school state family student group country problem hand part place case week company system ' +
  'program question work government number night point home water room mother area money story fact month lot right study book eye job word business issue ' +
  'side kind head house service friend father power hour game line end member law car city community name president team minute idea kid body information ' +
  'back parent face others level office door health person art war history party result change morning reason research girl guy moment air teacher force ' +
  'education foot boy age policy music market sense nation plan college interest death course someone experience river garden window paper morning table ' +
  'letter bridge forest mountain engine signal pattern record window harbor season village station journey shadow lantern meadow compass anchor orchard ' +
  'ledger voyage quiet bright narrow gentle steady distant careful simple common early final clear new old long small large public local'
).split(' ');

// --- MD5 and RC4 (Standard security handler) ---

const MD5_K = Uint32Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
const MD5_R = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_S = Array.from({ length: 64 }, (_, i) => MD5_R[(i >> 4) * 4 + (i & 3)]);

function md5(data: Uint8Array): Uint8Array {
  const len = data.length;
  const total = (((len + 8) >>> 6) + 1) << 6;
  const buf = new Uint8Array(total);
  buf.set(data);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 8, (len << 3) >>> 0, true);
  dv.setUint32(total - 4, Math.floor(len / 536870912), true);
  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);
  for (let off = 0; off < total; off += 64) {
    for (let j = 0; j < 16; j++) m[j] = dv.getUint32(off + j * 4, true);
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      f = (f + a + MD5_K[i] + m[g]) >>> 0;
      a = d;
      d = c;
      c = b;
      const s = MD5_S[i];
      b = (b + (((f << s) | (f >>> (32 - s))) >>> 0)) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const out = new Uint8Array(16);
  const odv = new DataView(out.buffer);
  odv.setUint32(0, a0, true);
  odv.setUint32(4, b0, true);
  odv.setUint32(8, c0, true);
  odv.setUint32(12, d0, true);
  return out;
}

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = new Uint8Array(256);
  for (let i = 0; i < 256; i++) s[i] = i;
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    const t = s[i];
    s[i] = s[j];
    s[j] = t;
  }
  const out = new Uint8Array(data.length);
  for (let k = 0, a = 0, b = 0; k < data.length; k++) {
    a = (a + 1) & 255;
    b = (b + s[a]) & 255;
    const t = s[a];
    s[a] = s[b];
    s[b] = t;
    out[k] = data[k] ^ s[(s[a] + s[b]) & 255];
  }
  return out;
}

const PAD = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function latin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out[i] = c < 256 ? c : 63;
  }
  return out;
}

function hex(b: Uint8Array): string {
  let o = '';
  for (let i = 0; i < b.length; i++) o += (b[i] < 16 ? '0' : '') + b[i].toString(16);
  return o;
}

function padPassword(pw: string): Uint8Array {
  const b = latin1(pw).subarray(0, 32);
  return concat(b, PAD.subarray(0, 32 - b.length));
}

function rc4Rounds(key: Uint8Array, data: Uint8Array): Uint8Array {
  let out = rc4(key, data);
  for (let i = 1; i <= 19; i++) out = rc4(key.map((k) => k ^ i), out);
  return out;
}

interface Crypto {
  o: Uint8Array;
  u: Uint8Array;
  objKey(num: number): Uint8Array;
}

function makeCrypto(userPassword: string, id: Uint8Array): Crypto {
  const n = 16;
  let h = md5(padPassword(`${userPassword}-owner`));
  for (let i = 0; i < 50; i++) h = md5(h);
  const o = rc4Rounds(h.subarray(0, n), padPassword(userPassword));
  let k = md5(concat(padPassword(userPassword), o, Uint8Array.from([0xfc, 0xff, 0xff, 0xff]), id));
  for (let i = 0; i < 50; i++) k = md5(k.subarray(0, n));
  const key = k.subarray(0, n);
  const u = concat(rc4Rounds(key, md5(concat(PAD, id))), new Uint8Array(16));
  return {
    o,
    u,
    objKey: (num) => md5(concat(key, Uint8Array.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0]))).subarray(0, Math.min(n + 5, 16)),
  };
}

// --- Text helpers ---

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function defaultPageText(index: number): string[] {
  const rng = mulberry32(index * 7919 + 17);
  const word = () => VOCAB[Math.floor(rng() * VOCAB.length)];
  const sentence = () => {
    const n = 8 + Math.floor(rng() * 7);
    const ws = Array.from({ length: n }, word);
    return `${ws[0][0].toUpperCase()}${ws[0].slice(1)} ${ws.slice(1).join(' ')}.`;
  };
  const paragraphs: string[] = [];
  for (let p = 0; p < 5; p++) {
    const sentences = Array.from({ length: 4 }, sentence);
    if (p === 0) sentences.unshift(`page ${index + 1} marker.`, ...(index === 0 ? ['Tessera reads this synthetic document.'] : []));
    paragraphs.push(sentences.join(' '));
  }
  return paragraphs;
}

function wrap(text: string): string[] {
  const lines: string[] = [];
  let line = '';
  for (const w of text.split(/\s+/)) {
    if (!w) continue;
    if (line && line.length + 1 + w.length > WRAP_CHARS) {
      lines.push(line);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) lines.push(line);
  return lines;
}

// Literal string for content streams and unencrypted objects; output is pure ASCII.
function lit(s: string): string {
  return `(${s.replace(/[()\\]/g, '\\$&').replace(/[^\x20-\x7e]/g, (c) => (c.charCodeAt(0) < 256 ? `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}` : '?'))})`;
}

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

export function makeSyntheticPdf(opts: SyntheticPdfOptions): Uint8Array {
  const { pages } = opts;
  if (!Number.isInteger(pages) || pages < 1 || pages > 5000) throw new RangeError('pages must be an integer from 1 to 5000');
  const checkPage = (p: number) => {
    if (!Number.isInteger(p) || p < 0 || p >= pages) throw new RangeError(`page index ${p} is outside 0..${pages - 1}`);
  };
  const pageText = opts.pageText ?? defaultPageText;
  const figures = new Set(opts.figures ?? []);
  figures.forEach(checkPage);

  const idSeed = latin1(JSON.stringify(opts) + (opts.pageText ? pageText(0).join('\n') : ''));
  const id = md5(idSeed);
  const crypto = opts.userPassword ? makeCrypto(opts.userPassword, id) : null;

  const objs: (string | Uint8Array)[][] = [];
  const pageObj = (i: number) => 6 + 2 * i;
  let next = 6 + 2 * pages;
  const alloc = () => next++;

  const setObj = (n: number, body: string) => {
    objs[n] = [`${n} 0 obj\n${body}\nendobj\n`];
  };
  const setStream = (n: number, dict: string, data: string) => {
    if (crypto) {
      const enc = rc4(crypto.objKey(n), latin1(data));
      objs[n] = [`${n} 0 obj\n<< ${dict} /Length ${enc.length} >>\nstream\n`, enc, '\nendstream\nendobj\n'];
    } else objs[n] = [`${n} 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`, data, '\nendstream\nendobj\n'];
  };
  // String inside an object: encrypted per object when a password is set.
  const str = (n: number, s: string) => (crypto ? `<${hex(rc4(crypto.objKey(n), latin1(s)))}>` : lit(s));

  const annotsByPage = new Map<number, number[]>();
  const addAnnot = (page: number, n: number) => annotsByPage.set(page, [...(annotsByPage.get(page) ?? []), n]);

  for (const l of opts.links ?? []) {
    checkPage(l.page);
    const n = alloc();
    const [x1, y1, x2, y2] = l.rect;
    let action: string;
    if ('uri' in l) action = `<< /S /URI /URI ${str(n, l.uri)} >>`;
    else {
      checkPage(l.toPage);
      action = `<< /S /GoTo /D [${pageObj(l.toPage)} 0 R /XYZ null ${PAGE_H} null] >>`;
    }
    setObj(n, `<< /Type /Annot /Subtype /Link /Rect [${[x1, y1, x2, y2].map(fmt).join(' ')}] /Border [0 0 0] /F 4 /P ${pageObj(l.page)} 0 R /A ${action} >>`);
    addAnnot(l.page, n);
  }

  for (const a of opts.annotations ?? []) {
    checkPage(a.page);
    const n = alloc();
    const x1 = Math.min(a.rect[0], a.rect[2]);
    const x2 = Math.max(a.rect[0], a.rect[2]);
    const y1 = Math.min(a.rect[1], a.rect[3]);
    const y2 = Math.max(a.rect[1], a.rect[3]);
    const rect = [x1, y1, x2, y2].map(fmt).join(' ');
    const color = a.color.map(fmt).join(' ');
    const common =
      `/Type /Annot /Rect [${rect}] /C [${color}] /P ${pageObj(a.page)} 0 R /M ${str(n, CREATION_DATE)}` +
      (a.contents !== undefined ? ` /Contents ${str(n, a.contents)}` : '') +
      (a.author !== undefined ? ` /T ${str(n, a.author)}` : '');
    if (a.type === 'highlight') {
      const ap = alloc();
      setStream(
        ap,
        `/Type /XObject /Subtype /Form /BBox [${rect}] /Resources << /ExtGState << /GS0 << /Type /ExtGState /BM /Multiply /CA 0.4 /ca 0.4 >> >> >>`,
        `/GS0 gs ${color} rg ${fmt(x1)} ${fmt(y1)} ${fmt(x2 - x1)} ${fmt(y2 - y1)} re f`,
      );
      setObj(n, `<< ${common} /Subtype /Highlight /F 4 /QuadPoints [${[x1, y2, x2, y2, x1, y1, x2, y1].map(fmt).join(' ')}] /CA 0.4 /AP << /N ${ap} 0 R >> >>`);
    } else setObj(n, `<< ${common} /Subtype /Text /Name /Note /F 28 /Open false >>`);
    addAnnot(a.page, n);
  }

  let outlineRoot = 0;
  if (opts.outline?.length) {
    outlineRoot = alloc();
    const dest = (p: number) => {
      checkPage(p);
      return `/Dest [${pageObj(p)} 0 R /XYZ 0 ${PAGE_H} null]`;
    };
    const emit = (items: { title: string; page: number; uri?: string; children?: { title: string; page: number }[] }[], parent: number): number[] => {
      const nums = items.map(() => alloc());
      let total = items.length;
      items.forEach((it, i) => {
        const n = nums[i];
        const kids = it.children?.length ? emit(it.children, n) : [];
        const kidTotal = kids.length ? kids[kids.length - 1] : 0;
        total += kidTotal;
        const kidNums = kids.length ? kids.slice(0, -1) : [];
        setObj(
          n,
          `<< /Title ${str(n, it.title)} /Parent ${parent} 0 R${i > 0 ? ` /Prev ${nums[i - 1]} 0 R` : ''}${i < items.length - 1 ? ` /Next ${nums[i + 1]} 0 R` : ''}` +
            (kidNums.length ? ` /First ${kidNums[0]} 0 R /Last ${kidNums[kidNums.length - 1]} 0 R /Count ${kidTotal}` : '') +
            ` ${it.uri ? `/A << /S /URI /URI ${str(n, it.uri)} >>` : dest(it.page)} >>`,
        );
      });
      return [...nums, total];
    };
    const top = emit(opts.outline, outlineRoot);
    const total = top.pop() as number;
    setObj(outlineRoot, `<< /Type /Outlines /First ${top[0]} 0 R /Last ${top[top.length - 1]} 0 R /Count ${total} >>`);
  }

  for (let i = 0; i < pages; i++) {
    const out: string[] = [];
    let y = 720;
    const heading = (t: string) => {
      out.push(`BT /F2 18 Tf ${MARGIN} ${y} Td ${lit(t)} Tj ET`);
      y -= 28;
    };
    if (i === 0 && opts.title) heading(opts.title);
    const text = pageText(i);
    if (!opts.pageText) heading(`Section ${i + 1}`);
    y -= 4;
    out.push(`BT /F1 11 Tf ${LEADING} TL ${MARGIN} ${y} Td`);
    let first = true;
    for (const para of text) {
      if (!first) {
        out.push('T*');
        y -= LEADING;
      }
      first = false;
      for (const line of para === '' ? [''] : wrap(para)) {
        if (y < MARGIN) break;
        out.push(`${lit(line)} Tj T*`);
        y -= LEADING;
      }
    }
    out.push('ET');
    if (figures.has(i)) {
      const top = Math.max(Math.min(y - 10, 300), MARGIN + 190);
      const bottom = top - 150;
      const rng = mulberry32(i * 104729 + 5);
      out.push(`0.6 G 1 w ${MARGIN} ${bottom} 300 150 re S`, '0.2 0.4 0.8 rg');
      for (let b = 0; b < 6; b++) out.push(`${MARGIN + 15 + b * 47} ${bottom + 10} 32 ${fmt(20 + rng() * 110)} re f`);
      out.push('0 g', `BT /F1 11 Tf ${MARGIN} ${bottom - 16} Td ${lit(`Figure ${i + 1}`)} Tj ET`);
    }
    const content = pageObj(i) + 1;
    setStream(content, '', out.join('\n'));
    const annots = annotsByPage.get(i);
    setObj(
      pageObj(i),
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Rotate 0 /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${content} 0 R${annots ? ` /Annots [${annots.map((a) => `${a} 0 R`).join(' ')}]` : ''} >>`,
    );
  }

  const encryptNum = crypto ? alloc() : 0;
  if (crypto) setObj(encryptNum, `<< /Filter /Standard /V 2 /R 3 /Length 128 /P -4 /O <${hex(crypto.o)}> /U <${hex(crypto.u)}> >>`);

  setObj(1, `<< /Type /Catalog /Pages 2 0 R${outlineRoot ? ` /Outlines ${outlineRoot} 0 R /PageMode /UseOutlines` : ''} >>`);
  setObj(2, `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${pageObj(i)} 0 R`).join(' ')}] /Count ${pages} >>`);
  setObj(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  setObj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  setObj(5, `<< ${opts.title ? `/Title ${str(5, opts.title)} ` : ''}/Producer ${str(5, 'Tessera synthetic PDF')} /CreationDate ${str(5, CREATION_DATE)} >>`);

  const parts: (string | Uint8Array)[] = [Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
  let offset = (parts[0] as Uint8Array).length;
  const offsets: number[] = [];
  for (let n = 1; n < next; n++) {
    offsets[n] = offset;
    for (const p of objs[n]) {
      parts.push(p);
      offset += p.length;
    }
  }
  const idHex = `<${hex(id)}>`;
  const xref = ['xref', `0 ${next}`, '0000000000 65535 f '];
  for (let n = 1; n < next; n++) xref.push(`${String(offsets[n]).padStart(10, '0')} 00000 n `);
  parts.push(`${xref.join('\n')}\ntrailer\n<< /Size ${next} /Root 1 0 R /Info 5 0 R${crypto ? ` /Encrypt ${encryptNum} 0 R` : ''} /ID [${idHex} ${idHex}] >>\nstartxref\n${offset}\n%%EOF\n`);

  // One encode per run of strings; all strings are ASCII.
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) chunks.push(enc.encode(run.join('')));
    run = [];
  };
  for (const p of parts) {
    if (typeof p === 'string') run.push(p);
    else {
      flush();
      chunks.push(p);
    }
  }
  flush();
  return concat(...chunks);
}

export function truncatePdf(bytes: Uint8Array, keep = 0.5): Uint8Array {
  const k = Math.min(1, Math.max(0, keep));
  return bytes.slice(0, Math.floor(bytes.length * k));
}
