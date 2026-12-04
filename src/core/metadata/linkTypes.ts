/**
 * Link type names. A type comes from an inline field key (`supports:: [[Note]]`) or a property
 * name (`supports: "[[Note]]"`): letters, digits, spaces, "-" and "_", compared case-insensitively.
 */

const RE_TYPE_UNICODE = /[\p{L}\p{N}\p{M}]/u;
const RE_TYPE_NAME = /^[\p{L}\p{N}\p{M} _-]+$/u;

/** True for a character code that can appear in a link type name. */
export function isLinkTypeChar(c: number): boolean {
  if (c < 128) return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 32 || c === 45 || c === 95;
  if (c >= 0xd800 && c <= 0xdfff) return false;
  return RE_TYPE_UNICODE.test(String.fromCharCode(c));
}

/** Lowercased, trimmed name with inner whitespace collapsed, or null when `key` is not a valid type name. */
export function normalizeLinkType(key: string): string | null {
  const k = key.trim();
  if (!k || k.length > 64 || !RE_TYPE_NAME.test(k)) return null;
  return k.toLowerCase().replace(/\s+/g, ' ');
}

/** Theme color tokens for link types, in the order a type's hash picks them. */
export const LINK_TYPE_COLOR_TOKENS = ['--color-blue', '--color-orange', '--color-purple', '--color-green', '--color-pink', '--color-cyan', '--color-red', '--color-yellow'] as const;

/** Types whose meaning suggests a color: agreement green, disagreement red. Indexes into the tokens above. */
const KNOWN_SLOTS: Record<string, number> = { supports: 3, refutes: 6, contradicts: 6, extends: 0, related: 5 };

/**
 * Palette slot of a type. It depends on the name alone, so a type keeps its color in every pane,
 * graph and session; two types can share a slot.
 */
export function linkTypeSlot(type: string): number {
  const known = KNOWN_SLOTS[type];
  if (known !== undefined) return known;
  let h = 0x811c9dc5;
  for (let i = 0; i < type.length; i++) h = Math.imul(h ^ type.charCodeAt(i), 0x01000193);
  // FNV's low bits cluster on similar names, so mix before taking the remainder.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) % LINK_TYPE_COLOR_TOKENS.length;
}

/** CSS color of a type, as a `var()` of a theme token. */
export function linkTypeColor(type: string): string {
  return `var(${LINK_TYPE_COLOR_TOKENS[linkTypeSlot(type)]})`;
}
