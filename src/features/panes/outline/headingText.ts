import { headingKey, stripHeadingForLink } from '@/core/links';
import { parseMarkdown } from '@/core/metadata/parse';
import type { LinkRef } from '@/core/metadata/types';
import { plainText } from '../shared/snippet';

const SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ',
  mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  cdot: '·', times: '×', div: '÷', pm: '±', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', infty: '∞',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftarrow: '⇐', leftrightarrow: '↔', in: '∈', subset: '⊂', cup: '∪', cap: '∩',
  sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇', ldots: '…', dots: '…', cdots: '…', forall: '∀', exists: '∃', sqrt: '√',
};

const SUB = '₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎';
const SUB_FROM = '0123456789+-=()';
const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ';
const SUP_FROM = '0123456789+-=()ni';
const SUB_LETTERS: Record<string, string> = { a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ', l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ', u: 'ᵤ', v: 'ᵥ', x: 'ₓ' };

function script(body: string, table: 'sub' | 'sup'): string {
  let out = '';
  for (const ch of body) {
    const i = (table === 'sub' ? SUB_FROM : SUP_FROM).indexOf(ch);
    const mapped = i >= 0 ? (table === 'sub' ? SUB : SUP)[i] : table === 'sub' ? SUB_LETTERS[ch] : undefined;
    if (!mapped) return (table === 'sub' ? '_' : '^') + body;
    out += mapped;
  }
  return out;
}

/** Inline TeX as plain text: unwraps font commands, maps common symbols and writes simple scripts with Unicode. */
export function texToPlain(tex: string): string {
  let s = tex;
  for (let i = 0; i < 4; i++) {
    s = s.replace(/\\(?:mathbf|mathrm|mathit|mathcal|mathbb|mathsf|mathtt|mathscr|text|textbf|textit|textrm|operatorname|boldsymbol|vec|hat|bar|tilde|overline|underline)\s*\{([^{}]*)\}/g, '$1');
    s = s.replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '$1/$2').replace(/\\sqrt\s*\{([^{}]*)\}/g, '√$1');
  }
  s = s.replace(/_\{([^{}]*)\}|_([A-Za-z0-9])/g, (_m, g: string | undefined, c: string | undefined) => script(g ?? c ?? '', 'sub'));
  s = s.replace(/\^\{([^{}]*)\}|\^([A-Za-z0-9])/g, (_m, g: string | undefined, c: string | undefined) => script(g ?? c ?? '', 'sup'));
  s = s.replace(/\\([A-Za-z]+)/g, (_m, name: string) => SYMBOLS[name] ?? '');
  return s.replace(/[{}\\]/g, '').replace(/\s+/g, ' ').trim();
}

/** The text a heading shows in the outline: inline math rendered as plain text and Markdown syntax stripped. */
export function headingLabel(heading: string): string {
  const withoutMath = heading.replace(/\$\$([^$]+)\$\$|\$([^$\n]+)\$/g, (_m, a: string | undefined, b: string | undefined) => texToPlain(a ?? b ?? ''));
  return plainText(withoutMath).replace(/\s+/g, ' ').trim();
}

/** Rewrites the text of one heading line, keeping its hashes, any closing hashes and a setext underline. */
export function renameHeadingInText(text: string, index: number, newText: string): string | null {
  const h = parseMarkdown(text).headings[index];
  if (!h) return null;
  const line = text.slice(h.pos.start, h.pos.end);
  const atx = /^(\s{0,3}#{1,6}[ \t]+)(.*?)([ \t]+#+[ \t]*)?$/.exec(line);
  const clean = newText.replace(/\s*\n\s*/g, ' ').trim();
  if (!clean) return null;
  if (atx) return text.slice(0, h.pos.start) + atx[1] + clean + (atx[3] ?? '') + text.slice(h.pos.end);
  // A setext heading keeps its underline; only the first line changes.
  const nl = line.indexOf('\n');
  const end = nl < 0 ? h.pos.end : h.pos.start + nl;
  return text.slice(0, h.pos.start) + clean + text.slice(end);
}

export interface LinkEdit {
  start: number;
  end: number;
  text: string;
}

/**
 * Edits that point links at a renamed heading. `refs` are the links to the note as the index found them;
 * a link counts when its subpath starts with the old heading, compared the way links resolve (case and
 * punctuation ignored). Nested subpaths ("#Old#Sub") keep their tail.
 */
export function headingLinkEdits(text: string, refs: LinkRef[], oldHeading: string, newHeading: string): LinkEdit[] {
  const oldKey = headingKey(stripHeadingForLink(oldHeading));
  const next = stripHeadingForLink(newHeading);
  const edits: LinkEdit[] = [];
  for (const r of refs) {
    if (r.frontmatterKey || !r.subpath.startsWith('#') || r.subpath.startsWith('#^')) continue;
    if (text.slice(r.pos.start, r.pos.end) !== r.original) continue;
    const first = r.subpath.slice(1).split('#')[0];
    if (headingKey(first) !== oldKey) continue;
    // Markdown links write spaces as %20 in the target.
    const encoded = r.markdown && /%20/.test(r.original);
    const find = '#' + (encoded ? first.replace(/ /g, '%20') : first);
    const at = r.original.indexOf(find);
    if (at < 0) continue;
    const replacement = '#' + (encoded ? next.replace(/ /g, '%20') : next);
    edits.push({ start: r.pos.start + at, end: r.pos.start + at + find.length, text: replacement });
  }
  return edits;
}

/** Applies edits that do not overlap, last first so offsets stay valid. */
export function applyLinkEdits(text: string, edits: LinkEdit[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}
