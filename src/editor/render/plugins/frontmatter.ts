import type MarkdownIt from 'markdown-it';
import type { StateBlock } from 'markdown-it';
import { parse as parseYaml } from 'yaml';
import { parseWikilinkInner } from '@/editor/syntax/patterns';
import { esc, type RenderEnv } from '../env';
import { codeBlockHtml } from './fence';
import { tagHtml } from './tags';
import { wikilinkHtml } from './wikilinks';

export interface FrontmatterOptions {
  /** Mode used when `env.frontmatter` is unset. */
  defaultMode?: 'visible' | 'hidden' | 'source';
}

function frontmatterRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  if (startLine !== 0 || state.blkIndent !== 0 || state.level !== 0 || (state.env as RenderEnv).nested) return false;
  const src = state.src;
  if (state.tShift[0] !== 0 || src.slice(state.bMarks[0], state.eMarks[0]).trimEnd() !== '---') return false;
  let close = -1;
  for (let l = 1; l < endLine; l++) {
    const s = src.slice(state.bMarks[l], state.eMarks[l]).trimEnd();
    if (s === '---' || s === '...') {
      close = l;
      break;
    }
  }
  if (close < 0) return false;
  if (silent) return true;
  const t = state.push('front_matter', '', 0);
  t.block = true;
  t.markup = '---';
  t.content = close > 1 ? src.slice(state.bMarks[1], state.eMarks[close - 1]) : '';
  t.map = [0, close + 1];
  state.line = close + 1;
  return true;
}

const URL_RE = /^(?:https?|mailto|obsidian):\S+$/i;
const WIKILINK_G = /\[\[([^\]\n]+)\]\]/g;

function textValueHtml(s: string, env: RenderEnv): string {
  if (URL_RE.test(s)) return `<a class="external-link" href="${esc(s)}" target="_blank" rel="noopener noreferrer">${esc(s)}</a>`;
  let out = '';
  let last = 0;
  for (const m of s.matchAll(WIKILINK_G)) {
    out += esc(s.slice(last, m.index));
    out += wikilinkHtml(parseWikilinkInner(m[1]), env);
    last = m.index! + m[0].length;
  }
  return out + esc(s.slice(last));
}

function scalarHtml(v: unknown, env: RenderEnv): string {
  if (v === null || v === undefined || v === '') return '<span class="md-property-empty">Empty</span>';
  if (typeof v === 'boolean') return `<input type="checkbox" class="md-property-checkbox" disabled${v ? ' checked' : ''}>`;
  if (typeof v === 'number') return `<span class="md-property-number">${esc(String(v))}</span>`;
  if (typeof v === 'string') return textValueHtml(v, env);
  if (v instanceof Date) return esc(v.toISOString());
  return `<code>${esc(JSON.stringify(v))}</code>`;
}

function tagsHtml(v: unknown): string {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\s]+/) : [];
  const tags = list.map((x) => String(x ?? '').trim().replace(/^#/, '')).filter(Boolean);
  if (!tags.length) return '<span class="md-property-empty">Empty</span>';
  return `<div class="md-property-pills">${tags.map((t) => tagHtml('#' + t)).join('')}</div>`;
}

function valueHtml(key: string, v: unknown, env: RenderEnv): string {
  const k = key.toLowerCase();
  if (k === 'tags' || k === 'tag') return tagsHtml(v);
  if (Array.isArray(v)) {
    if (!v.length) return '<span class="md-property-empty">Empty</span>';
    return `<div class="md-property-pills">${v.map((x) => `<span class="md-property-pill">${scalarHtml(x, env)}</span>`).join('')}</div>`;
  }
  return scalarHtml(v, env);
}

/** Read-only properties table for a YAML frontmatter block. Invalid YAML falls back to the source. */
export function propertiesHtml(yaml: string, env: RenderEnv): string {
  let data: unknown;
  try {
    data = parseYaml(yaml);
  } catch {
    return codeBlockHtml(yaml, 'yaml', env, ' data-frontmatter="invalid"');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
  const rows = Object.entries(data as Record<string, unknown>)
    .map(([k, v]) => `<tr class="md-property" data-property="${esc(k)}"><th class="md-property-key">${esc(k)}</th><td class="md-property-value">${valueHtml(k, v, env)}</td></tr>`)
    .join('');
  if (!rows) return '';
  return `<div class="md-properties"><div class="md-properties-heading">Properties</div><table class="md-properties-table"><tbody>${rows}</tbody></table></div>\n`;
}

/** Leading `---` YAML frontmatter, removed from the body and shown per `env.frontmatter`. */
export function frontmatterPlugin(md: MarkdownIt, opts: FrontmatterOptions = {}): void {
  md.block.ruler.before('table', 'front_matter', frontmatterRule);
  md.renderer.rules.front_matter = (tokens, idx, _o, env: RenderEnv) => {
    const mode = env?.frontmatter ?? opts.defaultMode ?? 'visible';
    if (mode === 'hidden') return '';
    if (mode === 'source') return codeBlockHtml(tokens[idx].content, 'yaml', env, ' data-frontmatter="source"');
    return propertiesHtml(tokens[idx].content, env ?? {});
  };
}
