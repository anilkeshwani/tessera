import { sanitizeCss } from '../cssSanitize';
import { bridgeFor } from './compat';

/**
 * Final CSS for a theme or snippet: external references removed through the CSS parser, and the
 * bridge for Obsidian-style variables appended to the sanitized text. `refused` is true when the
 * runtime cannot sanitize, and nothing may then be applied.
 */
export function prepareCss(raw: string): { css: string; removed: string[]; refused: boolean } {
  const clean = sanitizeCss(raw);
  if (!clean) return { css: '', removed: [], refused: true };
  return { css: clean.css + bridgeFor(clean.css), removed: clean.removed, refused: false };
}
