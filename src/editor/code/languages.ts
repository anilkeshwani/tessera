import { LanguageDescription, LanguageSupport, StreamLanguage } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { tags } from '@lezer/highlight';

const ALIASES: Record<string, string> = {
  python3: 'python', py: 'python', py3: 'python', ipython: 'python', pycon: 'python', jupyter: 'python',
  sh: 'shell', zsh: 'shell', bash: 'shell', shellscript: 'shell', console: 'shell', terminal: 'shell', git: 'shell',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript', ts: 'typescript',
  jsonc: 'json5', yml: 'yaml', 'c++': 'cpp', cc: 'cpp', h: 'cpp', hpp: 'cpp',
  rb: 'ruby', rs: 'rust', golang: 'go', md: 'markdown', proto: 'protobuf', bib: 'bibtex',
  make: 'makefile', docker: 'dockerfile', conf: 'ini', cfg: 'ini', tex: 'latex', patch: 'diff',
  emacs: 'lisp', elisp: 'lisp',
};
const PLAIN = new Set(['text', 'txt', 'plain', 'plaintext', 'none', 'default', 'block', 'output', 'log']);

/** Fence attributes never participate in grammar matching. */
export function codeInfoTag(info: string): string {
  return /^[{.]*(\S+?)(?=[\s}:,]|$)/.exec(info.trim())?.[1]?.toLowerCase() ?? '';
}

export function codeLanguageName(info: string): string {
  const name = codeInfoTag(info);
  return ALIASES[name] ?? name;
}

export function isPlainCode(info: string): boolean {
  return PLAIN.has(codeLanguageName(info));
}

const EXTRA = [
  LanguageDescription.of({ name: 'makefile', load: async () => new LanguageSupport(StreamLanguage.define((await import('./legacy')).makefile)) }),
  LanguageDescription.of({ name: 'bibtex', load: async () => new LanguageSupport(StreamLanguage.define((await import('./legacy')).bibtex)) }),
  LanguageDescription.of({ name: 'json5', load: async () => new LanguageSupport(StreamLanguage.define({ ...(await import('@codemirror/legacy-modes/mode/javascript')).json, tokenTable: { property: tags.propertyName } })) }),
];

export function codeLanguage(info: string): LanguageDescription | null {
  const name = codeLanguageName(info);
  if (!name || PLAIN.has(name)) return null;
  return LanguageDescription.matchLanguageName(EXTRA, name, false)
    ?? LanguageDescription.matchLanguageName(languages, name === 'cpp' ? 'c++' : name, false);
}

export function canDetectCode(info: string): boolean {
  const name = codeLanguageName(info);
  return !name || name === 'unknown' || name === 'auto' || name === 'autodetect';
}
