const MAGIC = 'age-encryption.org/v1\n';
/** Header bytes scanned. Two hybrid post-quantum stanzas take about 3,300. */
const MAX_HEADER = 65_536;
/** An age payload is at least a 16-byte nonce and one 16-byte chunk tag. */
const MIN_PAYLOAD = 32;

/**
 * Binary age data, judged by the shape of its whole header: the version line, at least one
 * recipient stanza with a canonical base64 body, the MAC line and a payload long enough to hold a
 * nonce and a tag. Text is never taken for ciphertext, and neither is a file that only starts
 * with the version line. The check reads no key, so it cannot tell who can decrypt the file.
 */
export function isCiphertext(d: string | Uint8Array | undefined): boolean {
  if (!(d instanceof Uint8Array) || d.length < MAGIC.length) return false;
  const head = new TextDecoder('latin1').decode(d.subarray(0, MAX_HEADER));
  if (!head.startsWith(MAGIC)) return false;
  let pos = MAGIC.length;
  let stanzas = 0;
  let inBody = false;
  for (;;) {
    const nl = head.indexOf('\n', pos);
    if (nl < 0) return false;
    const line = head.slice(pos, nl);
    pos = nl + 1;
    if (line.startsWith('---')) return !inBody && stanzas > 0 && /^--- [A-Za-z0-9+/]{43}$/.test(line) && d.length - pos >= MIN_PAYLOAD;
    if (line.startsWith('-> ')) {
      if (inBody || !/^-> [\x21-\x7e]+( [\x21-\x7e]+)*$/.test(line)) return false;
      stanzas++;
      inBody = true;
    } else {
      // A stanza body is base64 in lines of 64 columns and ends with a shorter line.
      if (!inBody || line.length > 64 || !/^[A-Za-z0-9+/]*$/.test(line)) return false;
      if (line.length < 64) inBody = false;
    }
  }
}
