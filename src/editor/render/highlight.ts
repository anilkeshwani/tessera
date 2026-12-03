import type { Language } from '@codemirror/language';
import { classHighlighter, highlightTree } from '@lezer/highlight';

const MAX_HIGHLIGHT = 100_000;
const languages = new Map<string, Promise<Language | null>>();

function loadLanguage(name: string): Promise<Language | null> {
  const key = name.toLowerCase();
  let p = languages.get(key);
  if (!p) {
    p = (async () => {
      const [{ languages: list }, { LanguageDescription }] = await Promise.all([
        import('@codemirror/language-data'),
        import('@codemirror/language'),
      ]);
      const desc = LanguageDescription.matchLanguageName(list, key, true);
      if (!desc) return null;
      return (await desc.load()).language;
    })().catch(() => null);
    languages.set(key, p);
  }
  return p;
}

/** Replaces the text of `codeEl` with `tok-*` spans once the language for `lang` has loaded. */
export async function highlightCode(code: string, lang: string, codeEl: HTMLElement): Promise<void> {
  if (!lang || code.length > MAX_HIGHLIGHT) return;
  const language = await loadLanguage(lang);
  if (!language || codeEl.textContent !== code) return;
  const doc = codeEl.ownerDocument;
  const tree = language.parser.parse(code);
  const frag = doc.createDocumentFragment();
  let pos = 0;
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (from > pos) frag.append(code.slice(pos, from));
    const span = doc.createElement('span');
    span.className = classes;
    span.textContent = code.slice(from, to);
    frag.append(span);
    pos = to;
  });
  if (pos < code.length) frag.append(code.slice(pos));
  codeEl.replaceChildren(frag);
  codeEl.classList.add('is-highlighted');
}
