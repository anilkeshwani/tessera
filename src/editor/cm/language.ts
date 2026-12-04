import { markdown, commonmarkLanguage } from '@codemirror/lang-markdown';
import { languages } from '@codemirror/language-data';
import { GFM } from '@lezer/markdown';
import type { LanguageSupport } from '@codemirror/language';
import { obsidianMarkdown } from '../syntax/obsidian';
import { largeParagraph } from '../syntax/large_paragraph';
import { cachedTableSyntax } from '../live/tableSyntax';

/** Markdown language with GFM and the Obsidian extensions. Code fences load their grammar lazily. */
export function markdownSupport(): LanguageSupport {
  return markdown({ base: commonmarkLanguage, extensions: [GFM, obsidianMarkdown, largeParagraph, cachedTableSyntax()], codeLanguages: languages, addKeymap: false });
}
