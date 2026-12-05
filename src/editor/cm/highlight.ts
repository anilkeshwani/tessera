import { HighlightStyle, languageDataProp, syntaxHighlighting } from '@codemirror/language';
import { commonmarkLanguage } from '@codemirror/lang-markdown';
import { tagHighlighter, tags as t } from '@lezer/highlight';
import type { Extension } from '@codemirror/state';
import { mdTags } from '../syntax/obsidian';

/** Markdown token classes (styled in editor.css), plus tok-* classes for code inside fences. */
const markdownStyle = HighlightStyle.define([
  { tag: t.heading1, class: 'cmt-heading cmt-h1' },
  { tag: t.heading2, class: 'cmt-heading cmt-h2' },
  { tag: t.heading3, class: 'cmt-heading cmt-h3' },
  { tag: t.heading4, class: 'cmt-heading cmt-h4' },
  { tag: t.heading5, class: 'cmt-heading cmt-h5' },
  { tag: t.heading6, class: 'cmt-heading cmt-h6' },
  { tag: t.strong, class: 'cmt-strong' },
  { tag: t.emphasis, class: 'cmt-em' },
  { tag: t.strikethrough, class: 'cmt-strike' },
  { tag: t.link, class: 'cmt-link' },
  { tag: t.url, class: 'cmt-url' },
  { tag: t.monospace, class: 'cmt-code' },
  { tag: t.processingInstruction, class: 'cmt-formatting' },
  { tag: t.quote, class: 'cmt-quote' },
  { tag: t.list, class: 'cmt-list' },
  { tag: t.contentSeparator, class: 'cmt-hr' },
  { tag: t.labelName, class: 'cmt-label' },
  { tag: mdTags.wikilink, class: 'cmt-wikilink' },
  { tag: mdTags.embed, class: 'cmt-wikilink cmt-embed' },
  { tag: mdTags.tag, class: 'cmt-tag' },
  { tag: mdTags.highlight, class: 'cmt-highlight' },
  { tag: mdTags.comment, class: 'cmt-comment' },
  { tag: mdTags.math, class: 'cmt-math' },
  { tag: mdTags.footnote, class: 'cmt-footnote' },
  { tag: mdTags.blockId, class: 'cmt-block-id' },
  { tag: mdTags.frontmatter, class: 'cmt-frontmatter' },
]);

/**
 * tok-* classes (colored in markdown.css) for code inside fences. Tags Markdown itself uses
 * (heading, link, emphasis) are left out so prose keeps the editor's own styling.
 */
const codeHighlighter = tagHighlighter([
  { tag: t.keyword, class: 'tok-keyword' },
  { tag: [t.string, t.docString], class: 'tok-string' },
  { tag: [t.number, t.integer, t.float], class: 'tok-number' },
  { tag: [t.bool, t.atom, t.null], class: 'tok-atom' },
  { tag: [t.regexp, t.escape, t.character], class: 'tok-regexp' },
  { tag: [t.lineComment, t.blockComment, t.docComment], class: 'tok-comment' },
  { tag: t.variableName, class: 'tok-variableName' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName)], class: 'tok-function' },
  { tag: t.propertyName, class: 'tok-propertyName' },
  { tag: [t.typeName, t.className, t.namespace, t.macroName], class: 'tok-typeName' },
  { tag: t.tagName, class: 'tok-tagName' },
  { tag: t.attributeName, class: 'tok-attributeName' },
  { tag: t.attributeValue, class: 'tok-attributeValue' },
  { tag: [t.operator, t.punctuation, t.bracket, t.separator], class: 'tok-operator' },
  { tag: [t.self, t.special(t.string)], class: 'tok-self' },
  { tag: t.invalid, class: 'tok-invalid' },
], { scope: node => node.prop(languageDataProp) !== commonmarkLanguage.data });

export function markdownHighlighting(): Extension {
  return [syntaxHighlighting(markdownStyle), syntaxHighlighting(codeHighlighter)];
}
