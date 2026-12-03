import { declaredVars } from '../shared';

/**
 * Mapping between Tessera tokens and the variable names documented for Obsidian-style themes.
 * Forward: the Obsidian name is an alias of the Tessera token, so snippets that read
 * `var(--background-primary)` follow the active Tessera theme.
 * Reverse: when a stylesheet declares the Obsidian name, `bridgeFor` makes the Tessera token follow it.
 */
export interface VarPair {
  obsidian: string;
  tessera: string;
  /** False when the Obsidian name is only an alias (a theme cannot drive the Tessera token through it). */
  reverse?: boolean;
  /** False when another pair already defines the forward alias for this Obsidian name. */
  forward?: boolean;
}

export const VAR_PAIRS: VarPair[] = [
  { obsidian: '--background-primary', tessera: '--bg-primary' },
  { obsidian: '--background-primary-alt', tessera: '--bg-secondary' },
  { obsidian: '--background-secondary', tessera: '--bg-secondary' },
  { obsidian: '--background-secondary-alt', tessera: '--bg-tertiary' },
  // The shell reads its own chrome tokens, which the stock schemes fix to literal colors.
  { obsidian: '--background-secondary', tessera: '--chrome-bg', forward: false },
  { obsidian: '--background-primary', tessera: '--tile-bg', forward: false },
  { obsidian: '--background-modifier-border', tessera: '--tile-border', forward: false },
  { obsidian: '--background-modifier-hover', tessera: '--bg-hover' },
  { obsidian: '--background-modifier-active-hover', tessera: '--bg-active' },
  { obsidian: '--background-modifier-border', tessera: '--border' },
  { obsidian: '--background-modifier-border-hover', tessera: '--border-strong' },
  { obsidian: '--background-modifier-border-focus', tessera: '--accent', reverse: false },
  { obsidian: '--background-modifier-form-field', tessera: '--bg-primary', reverse: false },
  { obsidian: '--background-modifier-message', tessera: '--bg-elevated', reverse: false },
  { obsidian: '--background-modifier-cover', tessera: '--bg-overlay' },
  { obsidian: '--interactive-normal', tessera: '--bg-tertiary', reverse: false },
  { obsidian: '--interactive-hover', tessera: '--bg-active', reverse: false },
  { obsidian: '--color-accent', tessera: '--accent' },
  { obsidian: '--color-accent-1', tessera: '--accent-hover' },
  { obsidian: '--interactive-accent', tessera: '--accent' },
  { obsidian: '--interactive-accent-hover', tessera: '--accent-hover' },
  { obsidian: '--text-on-accent', tessera: '--on-accent' },
  { obsidian: '--text-highlight-bg', tessera: '--text-highlight' },
  { obsidian: '--code-background', tessera: '--code-bg' },
  { obsidian: '--link-color', tessera: '--text-accent' },
  { obsidian: '--font-ui-smaller', tessera: '--font-size-ui-small' },
  { obsidian: '--font-ui-small', tessera: '--font-size-ui' },
  { obsidian: '--font-ui-medium', tessera: '--font-size-ui-large' },
  { obsidian: '--font-monospace', tessera: '--font-mono' },
  { obsidian: '--font-monospace-theme', tessera: '--font-mono', reverse: false },
  { obsidian: '--font-text-theme', tessera: '--font-text', reverse: false },
  { obsidian: '--font-interface-theme', tessera: '--font-interface', reverse: false },
  // Set inline on <html> by the appearance settings, so a stylesheet cannot override the Tessera side.
  { obsidian: '--font-text-size', tessera: '--font-size-text', reverse: false },
  { obsidian: '--line-height-normal', tessera: '--line-height-text' },
  { obsidian: '--file-line-width', tessera: '--line-width' },
];

/** Obsidian's neutral ramp and the Tessera tokens it stands for. Used in both directions. */
export const BASE_RAMP: { name: string; css: string; reverse?: string }[] = [
  { name: '--color-base-00', css: 'var(--bg-primary)', reverse: '--bg-primary' },
  { name: '--color-base-05', css: 'color-mix(in srgb, var(--bg-primary) 50%, var(--bg-secondary))' },
  { name: '--color-base-10', css: 'var(--bg-secondary)', reverse: '--bg-secondary' },
  { name: '--color-base-20', css: 'var(--bg-tertiary)', reverse: '--bg-tertiary' },
  { name: '--color-base-25', css: 'color-mix(in srgb, var(--bg-tertiary) 50%, var(--border))' },
  { name: '--color-base-30', css: 'var(--border)', reverse: '--border' },
  { name: '--color-base-35', css: 'color-mix(in srgb, var(--border) 50%, var(--border-strong))' },
  { name: '--color-base-40', css: 'var(--border-strong)', reverse: '--border-strong' },
  { name: '--color-base-50', css: 'var(--text-faint)', reverse: '--text-faint' },
  { name: '--color-base-60', css: 'color-mix(in srgb, var(--text-faint) 50%, var(--text-muted))' },
  { name: '--color-base-70', css: 'var(--text-muted)', reverse: '--text-muted' },
  { name: '--color-base-100', css: 'var(--text-normal)', reverse: '--text-normal' },
];

const SIZES = [
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 13, 14, 15, 16, 17, 18].map((n) => `--size-4-${n}: ${n * 4}px;`),
  ...[1, 2, 3].map((n) => `--size-2-${n}: ${n * 2}px;`),
];

/** Stylesheet with the forward aliases. Declared on `:root` only, so `body { ... }` rules still win. */
export const COMPAT_CSS = `/* Tessera: names used by Obsidian-style themes, mapped onto Tessera tokens. */
:root {
${VAR_PAIRS.filter((p) => p.forward !== false).map((p) => `  ${p.obsidian}: var(${p.tessera});`).join('\n')}
${BASE_RAMP.map((r) => `  ${r.name}: ${r.css};`).join('\n')}
  --radius-xl: 16px;
  --border-width: 1px;
  --font-ui-large: 20px;
  --line-height-tight: 1.3;
  --bold-weight: 600;
${SIZES.map((s) => `  ${s}`).join('\n')}
}
`;

/**
 * CSS that makes Tessera tokens follow the Obsidian-style variables a stylesheet declares.
 * It is appended to that stylesheet and only mentions names the stylesheet declares, because
 * declaring both directions unconditionally would make the two names reference each other.
 * The rule sits on `body.theme-*` (specificity 0,1,1): `body` inherits the stylesheet's values from
 * `<html>` and the Tessera tokens below it pick up the bridged ones.
 */
export function bridgeFor(css: string): string {
  const declared = declaredVars(css);
  const lines: string[] = [];
  for (const r of BASE_RAMP) if (r.reverse && declared.has(r.name)) lines.push(`  ${r.reverse}: var(${r.name});`);
  for (const p of VAR_PAIRS) if (p.reverse !== false && declared.has(p.obsidian)) lines.push(`  ${p.tessera}: var(${p.obsidian});`);
  if (!lines.length) return '';
  return `\n/* Tessera compatibility bridge */\nbody.theme-light,\nbody.theme-dark {\n${lines.join('\n')}\n}\n`;
}
