import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { inflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
// @ts-expect-error plain JS generator, also run on its own from the command line
import { buildVault, FACTS } from '../../scripts/generate_remote_test_vault.mjs';

/** Files the generator writes, `.tessera/settings.json` included. Update it with the generator. */
const EXPECTED_FILE_COUNT = 156;

const scratch: string[] = [];
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })));

function treeHashes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

function generate(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tessera-vault-gen-'));
  scratch.push(dir);
  execFileSync('node', ['scripts/generate_remote_test_vault.mjs', dir], { stdio: 'ignore' });
  return dir;
}

describe('remote test vault generator', () => {
  it('writes the same bytes on every run', () => {
    const a = treeHashes(generate());
    const b = treeHashes(generate());
    expect(b).toEqual(a);
    expect(Object.keys(a)).toHaveLength(EXPECTED_FILE_COUNT);
  });

  it('builds the expected number of files in memory', () => {
    const files = buildVault();
    expect(files).toHaveLength(EXPECTED_FILE_COUNT);
    expect(new Set(files.map((f: { path: string }) => f.path)).size).toBe(EXPECTED_FILE_COUNT);
  });

  it('matches the facts the end-to-end spec relies on', () => {
    expect(FACTS.visibleFiles).toBe(EXPECTED_FILE_COUNT - 1);
    expect(FACTS.longNoteLines).toBe(2000);
    expect(FACTS.tagNotes).toEqual({ '#roast': 24, '#roast/light': 8, '#origin/ethiopia': 7, '#origin': 37 });
    expect(FACTS.yirgacheffeNotes).toBe(4);
    expect(FACTS.originGuideBacklinkNotes).toBe(3);
  });

  it('keeps names in NFC and free of personal paths', () => {
    for (const { path, bytes } of buildVault() as { path: string; bytes: Buffer }[]) {
      expect(path).toBe(path.normalize('NFC'));
      if (/\.(md|json|canvas|base|csv|txt|svg)$/.test(path)) expect(bytes.toString('utf8')).not.toMatch(/\/Users\/|\/home\//);
    }
  });

  it('writes the edge-case notes the parity spec edits', () => {
    const byPath = new Map((buildVault() as { path: string; bytes: Buffer }[]).map((f) => [f.path, f.bytes]));
    const crlf = byPath.get('Edge cases/Crlf note.md')!.toString('utf8');
    expect(crlf.split('\r\n').length).toBeGreaterThan(3);
    expect(crlf.replace(/\r\n/g, '')).not.toContain('\n');
    expect([...byPath.get('Edge cases/Bom note.md')!.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(byPath.get('Scratch/Empty note.md')!.length).toBe(0);
    expect(byPath.get('Archive/Long roast log.md')!.toString('utf8').split('\n')).toHaveLength(2001);
  });

  it('writes valid PNG, PDF and canvas files', () => {
    const byPath = new Map((buildVault() as { path: string; bytes: Buffer }[]).map((f) => [f.path, f.bytes]));
    for (const [name, width] of [['roast-curve.png', 3], ['bean-closeup.png', 4]] as const) {
      const png = byPath.get(`Attachments/${name}`)!;
      expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(png.readUInt32BE(16)).toBe(width);
      // The IDAT chunk inflates to one filter byte plus width * 3 bytes per row.
      const idatAt = png.indexOf('IDAT');
      const length = png.readUInt32BE(idatAt - 4);
      const raw = inflateSync(png.subarray(idatAt + 4, idatAt + 4 + length));
      expect(raw.length).toBe(png.readUInt32BE(20) * (1 + width * 3));
    }
    const pdf = byPath.get('Attachments/sourcing-guide.pdf')!.toString('latin1');
    const xref = Number(/startxref\n(\d+)/.exec(pdf)![1]);
    expect(pdf.slice(xref, xref + 4)).toBe('xref');
    [...pdf.matchAll(/^(\d{10}) 00000 n $/gm)].forEach((m, i) => expect(pdf.slice(Number(m[1]))).toMatch(new RegExp(`^${i + 1} 0 obj`)));
    const canvas = JSON.parse(byPath.get('Boards/Roast week.canvas')!.toString('utf8'));
    expect(canvas.nodes.map((n: { type: string }) => n.type).sort()).toEqual(['file', 'link', 'text', 'text']);
    expect(canvas.edges).toHaveLength(3);
  });
});
