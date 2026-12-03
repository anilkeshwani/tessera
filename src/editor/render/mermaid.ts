type Mermaid = typeof import('mermaid').default;

let mermaidLoad: Promise<Mermaid> | null = null;
let initializedTheme: string | null = null;
let counter = 0;

function loadMermaid(): Promise<Mermaid> {
  mermaidLoad ??= import('mermaid')
    .then((m) => m.default)
    .catch((err) => {
      mermaidLoad = null;
      throw err;
    });
  return mermaidLoad;
}

function showFallback(el: HTMLElement, source: string, err: unknown): void {
  const doc = el.ownerDocument;
  const pre = doc.createElement('pre');
  pre.className = 'md-mermaid-source';
  pre.textContent = source;
  const note = doc.createElement('div');
  note.className = 'md-mermaid-error';
  const detail = err instanceof Error && err.message ? `: ${err.message.split('\n')[0]}` : '';
  note.textContent = `Diagram could not be rendered${detail}`;
  el.replaceChildren(pre, note);
  el.classList.add('is-error');
}

/** Renders a Mermaid diagram into `el`. Falls back to the source with a faint notice if loading or parsing fails. */
export async function renderMermaid(source: string, el: HTMLElement): Promise<void> {
  el.classList.add('md-mermaid');
  const doc = el.ownerDocument;
  const id = `md-mermaid-${++counter}`;
  try {
    const mermaid = await loadMermaid();
    const theme = doc.body?.classList.contains('theme-dark') ? 'dark' : 'default';
    if (theme !== initializedTheme) {
      mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'strict' });
      initializedTheme = theme;
    }
    const { svg, bindFunctions } = await mermaid.render(id, source);
    // Mermaid sanitizes labels itself under securityLevel "strict"; DOMPurify would strip the SVG styles it needs.
    el.innerHTML = svg;
    bindFunctions?.(el);
    el.classList.add('is-rendered');
  } catch (err) {
    // Mermaid leaves its scratch element behind when parsing fails.
    doc.getElementById(id)?.remove();
    doc.getElementById('d' + id)?.remove();
    showFallback(el, source, err);
  }
}
