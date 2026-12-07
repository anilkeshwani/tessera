import { markdown, commonmarkLanguage } from '@codemirror/lang-markdown';
import { codeLanguage } from '../code/languages';
import { GFM, Table, TaskList, type MarkdownParser } from '@lezer/markdown';
import { Language, LanguageSupport } from '@codemirror/language';
import { obsidianMarkdown } from '../syntax/obsidian';
import { largeParagraph } from '../syntax/large_paragraph';
import { customTaskList } from '../syntax/taskList';
import { cachedTableSyntax } from '../live/tableSyntax';
import { incrementalParagraphs } from '../syntax/incrementalParagraphs';

/** Markdown language with GFM and the Obsidian extensions. Code fences load their grammar lazily. */
export function markdownSupport(): LanguageSupport {
  const support = markdown({ base: commonmarkLanguage, extensions: [GFM.filter(extension => extension !== Table && extension !== TaskList), customTaskList, obsidianMarkdown, largeParagraph, cachedTableSyntax()], codeLanguages: codeLanguage, addKeymap: false });
  const parser = (support.language.parser as MarkdownParser).configure(incrementalParagraphs());
  return new LanguageSupport(new Language(support.language.data, parser, [], 'markdown'), support.support);
}
