import { classHighlighter, highlightTree } from '@lezer/highlight';
import { canDetectCode, codeLanguage, codeLanguageName } from '../code/languages';
import { DetectionCache, MAX_CODE_LENGTH } from '../code/detect';

export { DetectionCache };

/** Replaces the text of `codeEl` with `tok-*` spans once the language for `lang` has loaded. */
export async function highlightCode(code: string, lang: string, codeEl: HTMLElement, detection?: DetectionCache): Promise<void> {
  if (code.length > MAX_CODE_LENGTH) return;
  const detected = detection && canDetectCode(lang) ? detection.get(code)?.language : undefined;
  const name = detected ?? codeLanguageName(lang);
  const support = await codeLanguage(name)?.load().catch(() => null);
  if (!support || codeEl.textContent !== code) return;
  const language = support.language;
  if (detected) {
    const block = codeEl.closest<HTMLElement>('.md-code-block');
    const label = block?.querySelector<HTMLElement>('.md-code-lang');
    if (label) { label.textContent = detected; label.title = 'Detected language'; label.classList.add('is-detected'); }
    if (block) block.dataset.detectedLanguage = detected;
  }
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
