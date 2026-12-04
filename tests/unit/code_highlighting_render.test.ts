// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import type { App } from '@/core/app';
import { renderMarkdown } from '@/editor/render/render';
import { markdownSupport } from '@/editor/cm/language';
import { codeLanguage } from '@/editor/code/languages';
import { fencedCodeText } from '@/editor/code/preview';
import { fenceContexts, PYTHON_CODE } from './fixtures/code_fences';
import { buildHtmlDocument, codeSyntaxStyles } from '@/features/workflow/importexport/htmlDocument';

function app(detectCodeLanguage = true): App {
  return {
    settings: { store: { editor: { detectCodeLanguage, properties: 'hidden' } } },
    metadata: { resolve: () => null },
    workspace: {},
  } as unknown as App;
}

async function render(text: string, detection = true, isStatic = false): Promise<HTMLElement> {
  const element = document.createElement('div');
  const handle = renderMarkdown(app(detection), text, 'Synthetic.md', element, { sync: true, static: isStatic });
  await handle.done;
  handle.dispose();
  return element;
}

describe('code highlighting across Markdown containers', () => {
  for (const [context, wrap] of Object.entries(fenceContexts)) for (const fence of ['```', '~~~', '`````']) for (const tag of ['python', '']) {
    it(`${context}, ${fence}, ${tag || 'detected'} in the renderer and editor parser`, async () => {
      const text = wrap(`${fence}${tag}\n${PYTHON_CODE}\n${fence}`);
      const element = await render(text);
      expect(element.querySelector('.tok-keyword')?.textContent).toBe('def');
      expect(element.querySelector('code')?.textContent).toBe(PYTHON_CODE);
      expect(element.querySelector('.md-code-lang')?.textContent).toBe('python');
      expect(element.querySelector('.is-detected') !== null).toBe(!tag);
      await codeLanguage('python')!.load();
      const state = EditorState.create({ doc: text, extensions: [markdownSupport()] });
      const tree = ensureSyntaxTree(state, text.length, 1000)!;
      if (tag) {
        const keywords: string[] = [];
        highlightTree(tree, classHighlighter, (a, b, cls) => { if (cls.includes('tok-keyword')) keywords.push(text.slice(a, b)); });
        expect(keywords).toContain('def');
      } else {
        tree.iterate({ enter(node) {
          if (node.name === 'FencedCode') expect(fencedCodeText(state, node.node).code).toBe(PYTHON_CODE);
        } });
      }
    });
  }

  it('highlights exported HTML and normalized aliases', async () => {
    for (const tag of ['python3', '{.python}', 'python title="x.py"', 'python:file.py', 'python,linenos', 'unknown', '']) {
      const el = await render(`\`\`\`${tag}\n${PYTHON_CODE}\n\`\`\``, true, true);
      expect(el.querySelector('.tok-keyword')?.textContent).toBe('def');
      expect(el.querySelector('button')).toBeNull();
    }
  });

  it('honors the setting, plain tags and inline code', async () => {
    for (const tag of ['text', 'txt', 'plain', 'plaintext', 'none', 'default', 'block', 'output', 'log']) {
      const el = await render(`\`\`\`${tag}\n${PYTHON_CODE}\n\`\`\``);
      expect(el.querySelector('[class*="tok-"]')).toBeNull();
    }
    const el = await render(`\`def inline(): return 2\`\n\n\`\`\`\n${PYTHON_CODE}\n\`\`\``, false);
    expect(el.querySelector('[class*="tok-"]')).toBeNull();
    const tagged = await render(`\`\`\`python\n${PYTHON_CODE}\n\`\`\``, false);
    expect(tagged.querySelector('.tok-keyword')).not.toBeNull();
  });

  it('includes the active token rules in standalone HTML', async () => {
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = '.tok-keyword { color: var(--syntax-keyword); }';
    try {
      const el = await render(`\`\`\`\n${PYTHON_CODE}\n\`\`\``, true, true);
      const html = buildHtmlDocument({ title: 'Code colors', bodyHtml: el.innerHTML, variables: { '--syntax-keyword': '#875500' }, syntaxCss: codeSyntaxStyles(document) });
      expect(html).toContain('.tok-keyword');
      expect(html).toContain('color: var(--syntax-keyword)');
      expect(html).toContain('tok-keyword');
      expect(html).toContain('--syntax-keyword:#875500');
    } finally { style.remove(); }
  });
});
