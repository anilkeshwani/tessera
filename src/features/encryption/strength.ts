/**
 * A rough password strength estimate without a dictionary: the smaller of a character-based guess
 * and a word-based guess (each word of a passphrase counts about 13 bits, as one of 7,776
 * diceware words would), minus a penalty for very common choices. It steers the user toward
 * longer passwords; it is not a guarantee.
 */
export type Strength = 'empty' | 'weak' | 'fair' | 'strong';

const COMMON = ['password', 'passwort', 'qwerty', 'letmein', 'welcome', 'admin', 'iloveyou', 'dragon', 'monkey', 'secret', 'tessera', '123456', 'abc123'];
const WORD_BITS = 13;

function charBits(pw: string): number {
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 33;
  // A password drawn from a handful of characters ("abab...") gains little from its classes.
  pool = Math.min(pool, 2 * new Set(pw).size);
  // A run of repeated or consecutive characters counts as little more than one.
  let effective = 0;
  for (let i = 0; i < pw.length; i++) {
    const d = i ? pw.charCodeAt(i) - pw.charCodeAt(i - 1) : 99;
    effective += d === 0 || d === 1 || d === -1 ? 0.25 : 1;
  }
  return effective * Math.log2(Math.max(pool, 2));
}

/**
 * Distinct words of three or more letters at about 13 bits each (a repeated word adds 1 bit),
 * digits at 3.3 and other characters at 5.
 */
function wordBits(pw: string): number {
  const words = (pw.match(/\p{L}{3,}/gu) ?? []).map((w) => w.toLowerCase());
  const distinct = new Set(words).size;
  const rest = pw.replace(/\p{L}{3,}/gu, '').replace(/[\s\-_.]/g, '');
  let bits = distinct * WORD_BITS + (words.length - distinct);
  for (const c of rest) bits += /[0-9]/.test(c) ? 3.3 : /\p{L}/u.test(c) ? 4.7 : 5;
  return bits;
}

export function estimateBits(pw: string): number {
  if (!pw) return 0;
  let bits = Math.min(charBits(pw), wordBits(pw));
  if (COMMON.some((w) => pw.toLowerCase().includes(w))) bits -= 20;
  return Math.max(0, Math.round(bits));
}

export function strengthOf(pw: string): Strength {
  if (!pw) return 'empty';
  const bits = estimateBits(pw);
  return bits < 40 ? 'weak' : bits < 52 ? 'fair' : 'strong';
}
