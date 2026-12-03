type Katex = typeof import('katex').default;

let katexLoad: Promise<Katex> | null = null;

function loadKatex(): Promise<Katex> {
  katexLoad ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')])
    .then(([m]) => m.default)
    .catch((err) => {
      katexLoad = null;
      throw err;
    });
  return katexLoad;
}

/** Renders TeX into `el` with a lazily loaded KaTeX. On failure the TeX source stays visible. */
export async function renderMath(tex: string, el: HTMLElement, display: boolean): Promise<void> {
  try {
    const katex = await loadKatex();
    katex.render(tex, el, { displayMode: display, throwOnError: false, output: 'htmlAndMathml' });
    el.classList.add('is-rendered');
  } catch {
    el.textContent = tex;
    el.classList.add('is-error');
  }
}
