/**
 * A rough password strength estimate, without a dictionary dependency: bits from length and
 * character classes, minus penalties for repeats, sequences and very common choices. It only
 * steers the user toward longer passwords; it is not a guarantee.
 */
export type Strength = 'empty' | 'weak' | 'fair' | 'strong';

const COMMON = ['password', 'passwort', 'qwerty', 'letmein', 'welcome', 'admin', 'iloveyou', 'dragon', 'monkey', 'secret', 'tessera', '123456', 'abc123'];

export function estimateBits(pw: string): number {
  if (!pw) return 0;
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 33;
  // Count runs of a repeated or consecutive character as one.
  let effective = 0;
  for (let i = 0; i < pw.length; i++) {
    const d = i ? pw.charCodeAt(i) - pw.charCodeAt(i - 1) : 99;
    effective += d === 0 || d === 1 || d === -1 ? 0.25 : 1;
  }
  let bits = effective * Math.log2(Math.max(pool, 2));
  const lower = pw.toLowerCase();
  if (COMMON.some((w) => lower.includes(w))) bits -= 20;
  // Passphrases of several words are strong even in lowercase.
  const words = pw.trim().split(/[\s\-_.]+/).filter((w) => w.length >= 3);
  if (words.length >= 4) bits = Math.max(bits, words.length * 13);
  return Math.max(0, Math.round(bits));
}

export function strengthOf(pw: string): Strength {
  if (!pw) return 'empty';
  const bits = estimateBits(pw);
  return bits < 45 ? 'weak' : bits < 65 ? 'fair' : 'strong';
}
