import { describe, expect, it } from 'vitest';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdownSupport } from '@/editor/cm/language';
import { canDetectCode, codeLanguage, codeLanguageName, isPlainCode } from '@/editor/code/languages';

const aliases: Record<string, string[]> = {
  python: ['python', 'python3', 'py', 'py3', 'ipython', 'pycon', 'jupyter'],
  shell: ['sh', 'shell', 'zsh', 'bash', 'shellscript', 'console', 'terminal', 'git'],
  javascript: ['js', 'mjs', 'cjs', 'javascript', 'node'], jsx: ['jsx'],
  typescript: ['ts', 'typescript'], tsx: ['tsx'], json5: ['jsonc', 'json5'], yaml: ['yml'],
  cpp: ['c++', 'cpp', 'cc', 'h', 'hpp'], ruby: ['rb'], rust: ['rs'], go: ['golang'],
  markdown: ['md', 'markdown'], protobuf: ['proto', 'protobuf'], bibtex: ['bibtex', 'bib'],
  makefile: ['makefile', 'make'], dockerfile: ['dockerfile', 'docker'], ini: ['ini', 'conf', 'cfg'],
  latex: ['tex', 'latex'], diff: ['diff', 'patch'], lisp: ['emacs', 'elisp', 'lisp'],
};

describe('code language resolution', () => {
  for (const [canonical, names] of Object.entries(aliases)) it(`loads ${canonical} aliases`, async () => {
    const expected = codeLanguage(canonical);
    expect(expected).not.toBeNull();
    for (const alias of names) {
      expect(codeLanguage(alias.toUpperCase()), alias).toBe(expected);
      expect(canDetectCode(alias)).toBe(false);
    }
    expect((await expected!.load()).language.parser).toBeTruthy();
  });

  it('normalizes fence attributes without fuzzy language matching', async () => {
    await codeLanguage('python')!.load();
    for (const info of ['python title="x.py"', 'python {1,3-5}', '{python}', '{.python}', 'python:file.py', 'python,linenos', 'PYTHON']) {
      expect(codeLanguageName(info)).toBe('python');
      expect(codeLanguage(info)).toBe(codeLanguage('python'));
      const source = `\`\`\`${info}\ndef greet():\n  return 2\n\`\`\``;
      const state = EditorState.create({ doc: source, extensions: [markdownSupport()] });
      const keywords: string[] = [];
      highlightTree(ensureSyntaxTree(state, source.length, 1000)!, classHighlighter, (a, b, cls) => {
        if (cls.includes('tok-keyword')) keywords.push(source.slice(a, b));
      });
      expect(keywords, info).toContain('def');
    }
    expect(codeLanguage('my-python-example')).toBeNull();
    expect(codeLanguage('lean')).toBeNull();
    expect(canDetectCode('lean')).toBe(false);
  });

  it('keeps explicit plain tags plain and recognizes detection requests', () => {
    for (const tag of ['text', 'txt', 'plain', 'plaintext', 'none', 'default', 'block', 'output', 'log']) {
      expect(isPlainCode(tag.toUpperCase())).toBe(true);
      expect(canDetectCode(tag)).toBe(false);
      expect(codeLanguage(tag)).toBeNull();
    }
    for (const tag of ['', 'unknown', 'auto', 'autodetect']) expect(canDetectCode(tag)).toBe(true);
  });

  it('emits token classes from the additional grammars', async () => {
    for (const [lang, source] of [['make', '.PHONY: all\nall:\n\techo $(NAME)'], ['bib', '@article{sample,\n title = "Survey",\n year = 2042\n}'], ['json5', '{\n // local\n "enabled": true,\n}']]) {
      const parser = (await codeLanguage(lang)!.load()).language.parser;
      const classes: string[] = [];
      highlightTree(parser.parse(source), classHighlighter, (_from, _to, cls) => classes.push(cls));
      expect(classes.length, lang).toBeGreaterThan(0);
    }
  });
});
