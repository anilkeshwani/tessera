import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { armor, Decrypter } from 'age-encryption';
import * as cctv from 'cctv-age';
import { describe, expect, it } from 'vitest';

/**
 * The C2SP age test vectors, produced by the Go reference implementation. Tessera's decryption path
 * must open every success vector with the exact payload and reject every failure vector, which shows
 * that files written by the reference `age` tool and by Tessera are the same format.
 */
const vectors = ((cctv as unknown as { default?: Record<string, Uint8Array> }).default ?? (cctv as unknown as Record<string, Uint8Array>)) as Record<string, Uint8Array>;

interface Vector {
  name: string;
  expect: string;
  payload?: string;
  identities: string[];
  passphrases: string[];
  armored: boolean;
  body: Uint8Array;
}

function parse(name: string, raw: Uint8Array): Vector {
  let i = 0;
  const v: Vector = { name, expect: '', identities: [], passphrases: [], armored: false, body: new Uint8Array() };
  let compressed = false;
  for (;;) {
    const nl = raw.indexOf(10, i);
    const line = new TextDecoder().decode(raw.subarray(i, nl));
    i = nl + 1;
    if (line === '') break;
    const [k, ...rest] = line.split(': ');
    const val = rest.join(': ');
    if (k === 'expect') v.expect = val;
    else if (k === 'payload') v.payload = val;
    else if (k === 'identity') v.identities.push(val);
    else if (k === 'passphrase') v.passphrases.push(val);
    else if (k === 'armored') v.armored = val === 'yes';
    else if (k === 'compressed') compressed = val === 'zlib';
  }
  const body = raw.subarray(i);
  v.body = compressed ? new Uint8Array(inflateSync(body)) : body;
  return v;
}

const all = Object.entries(vectors)
  .filter(([k]) => k !== 'default')
  .map(([k, raw]) => parse(k, raw));

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

async function open(v: Vector): Promise<Uint8Array> {
  const file = v.armored ? armor.decode(new TextDecoder().decode(v.body)) : v.body;
  if (v.passphrases.length) {
    const d = new Decrypter();
    for (const p of v.passphrases) d.addPassphrase(p);
    return d.decrypt(file);
  }
  let last: unknown = new Error('no identity');
  for (const id of v.identities) {
    try {
      // The same Decrypter Tessera uses, without the Tessera header check (vectors carry none).
      const d = new Decrypter();
      d.addIdentity(id);
      return await d.decrypt(file);
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

describe('age interop (C2SP test vectors)', () => {
  it('covers the hybrid, X25519, scrypt, armor and stream vectors', () => {
    expect(all.length).toBeGreaterThan(100);
    expect(all.some((v) => v.name.startsWith('x25519') && v.expect === 'success')).toBe(true);
    expect(all.some((v) => v.name.startsWith('hybrid') && v.expect === 'success')).toBe(true);
    expect(all.some((v) => v.name.startsWith('scrypt') && v.expect === 'success')).toBe(true);
    expect(all.some((v) => v.name.startsWith('stream') && v.expect === 'payload failure')).toBe(true);
  });

  for (const v of all) {
    it(`${v.name}: ${v.expect}`, async () => {
      if (v.expect === 'success') {
        expect(sha(await open(v))).toBe(v.payload);
      } else {
        await expect(open(v)).rejects.toBeTruthy();
      }
    });
  }
});
