import type MarkdownIt from 'markdown-it';
import type { StateInline, Token } from 'markdown-it';
import { codeInfoTag, codeLanguage, isPlainCode } from '@/editor/code/languages';
import { createMarkdownIt } from '@/editor/render/markdown';
import { hasCodeBlockProcessor } from '@/editor/render/registry';

/** Text of a note that can load something, with the contexts it stands in. The same text in another context counts as new. */
export interface LivePart {
  contexts: string[];
  text: string;
}

const NOTE = 'note';
/** The note without its `%%comments%%`, so that text taken out of one counts as new. */
const UNCOMMENTED = 'uncommented';

/** Stands for text that a note shows as code or hides, so that the text around it does not join up. */
const MASK = '\ufffc';
const CODE_BLOCKS = new Set(['fence', 'code_block', 'math_block']);
const CODE_SPANS = new Set(['code_inline', 'math_inline']);
/** Nothing is code or hidden in a note without one of these. */
const HIDES = /[`~$\t]|<!--| {4}/;
/** A comment, an element whose content is no HTML, or a tag, whose attributes can hold "<!--". */
const HTML_PART = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(script|style|textarea|title|xmp|iframe|noscript)\b[\s\S]*?(?:<\/\1\b|$)|<\/?[a-z](?:[^>"']+|"[^"]*"|'[^']*'|["'])*>?/gi;

/** HTML without its comments, and whether the last one is still open at the end. */
function hideComments(html: string): { text: string; open: boolean } {
  let open = false;
  const text = html.replace(HTML_PART, (part) => {
    if (!part.startsWith('<!--')) return part;
    open = !/--!?>$/.test(part);
    return MASK;
  });
  return { text, open };
}

interface Step {
  /** Where the parser reads its next piece of the text, and the end it reads to. */
  at: number;
  end: number;
  /** Tokens written before. */
  tokens: number;
}

interface ProbeEnv {
  steps?: { of: Token[]; list: Step[] };
}

let parser: MarkdownIt | undefined;

/** The app's parser, which also notes where each inline piece starts: its tokens do not say it. */
function probingParser(): MarkdownIt {
  if (parser) return parser;
  parser = createMarkdownIt({ breaks: false });
  parser.inline.ruler.before('text', 'probe', (state: StateInline, silent: boolean) => {
    const { steps } = state.env as ProbeEnv;
    if (!silent && steps?.of === state.tokens) steps.list.push({ at: state.pos, end: state.posMax, tokens: state.tokens.length });
    return false;
  });
  return parser;
}

/** Text of a paragraph without its code, math and HTML comments. */
function liveInline(md: MarkdownIt, content: string, env: object): string {
  if (!HIDES.test(content)) return content;
  const tokens: Token[] = [];
  const list: Step[] = [];
  // Without the rules that run after the parser, which would merge tokens and so move them.
  md.inline.tokenize(new md.inline.State(content, md, { ...env, steps: { of: tokens, list } } satisfies ProbeEnv, tokens));
  let out = '';
  let done = 0;
  list.forEach(({ at, end, tokens: from }, i) => {
    const next = list[i + 1];
    // The text before a piece is written together with it.
    const token = tokens.slice(from, next?.tokens).find((t) => t.type !== 'text');
    const stop = Math.min(end, next?.at ?? end);
    if (!token) return;
    const code = CODE_SPANS.has(token.type);
    if (!code && !(token.type === 'html_inline' && token.content.startsWith('<!--'))) return;
    out += content.slice(done, at) + (code ? MASK : hideComments(content.slice(at, stop)).text);
    done = stop;
  });
  return out + content.slice(done);
}

/** A block that a feature or a plugin renders can load from the web, which plain code cannot. */
function isRendered(info: string): boolean {
  const lang = codeInfoTag(info);
  return !!lang && (hasCodeBlockProcessor(lang) || !(isPlainCode(lang) || codeLanguage(lang)));
}

/**
 * Splits a text by the contexts it is shown in. With `markdown` it is a complete note, of which code, math
 * and HTML comments are left out. Line breaks must be "\n".
 */
export function liveParts(source: string, markdown: boolean): LivePart[] {
  const parts: LivePart[] = [];
  let live = source;
  if (markdown && HIDES.test(source)) {
    const md = probingParser();
    const env = {};
    const tokens: Token[] = [];
    md.block.parse(source, md, env, tokens);
    const lines = source.split('\n');
    /** By first line. The cells of a table row share one. */
    const texts = new Map<number, { to: number; changed: boolean; list: string[] }>();
    let place: [number, number] = [0, 0];
    let openFrom = -1;
    for (const token of tokens) {
      place = token.map ?? place;
      if (CODE_BLOCKS.has(token.type)) {
        lines.fill('', ...place);
        if (token.type === 'fence' && isRendered(token.info)) parts.push({ contexts: [`block ${codeInfoTag(token.info)}`], text: token.content });
      } else if (token.type === 'inline' || token.type === 'html_block') {
        const html = token.type === 'html_block' ? hideComments(token.content) : null;
        if (html?.open && openFrom < 0) openFrom = place[1];
        const text = html ? html.text : liveInline(md, token.content, env);
        const row = texts.get(place[0]) ?? { to: place[1], changed: false, list: [] };
        row.list.push(text);
        row.changed ||= text !== token.content;
        texts.set(place[0], row);
      }
    }
    for (const [from, { to, changed, list }] of texts) {
      if (!changed) continue;
      lines.fill('', from, to);
      lines[from] = list.join('\n');
    }
    // A comment that its block leaves open hides what follows in the rendered note but not in the editor.
    if (openFrom >= 0) parts.push({ contexts: ['after an open comment'], text: lines.splice(openFrom).join('\n') });
    live = lines.join('\n');
  }
  if (!markdown || !live.includes('%%')) return [{ contexts: [NOTE, UNCOMMENTED], text: live }, ...parts];
  return [{ contexts: [NOTE], text: live }, { contexts: [UNCOMMENTED], text: live.replace(/%%[\s\S]*?(?:%%|$)/g, MASK) }, ...parts];
}
