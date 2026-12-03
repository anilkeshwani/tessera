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

/** Renders TeX into `el` with a lazily loaded KaTeX. Invalid TeX becomes a muted error chip that keeps the source in its tooltip. */
export async function renderMath(tex: string, el: HTMLElement, display: boolean): Promise<void> {
  let katex: Katex;
  try {
    katex = await loadKatex();
  } catch {
    el.textContent = tex;
    el.classList.add('is-error');
    return;
  }
  try {
    katex.render(tex, el, { displayMode: display, throwOnError: true, output: 'htmlAndMathml' });
    el.classList.remove('is-error');
    el.classList.add('is-rendered');
  } catch (err) {
    const msg = (err instanceof Error ? err.message : String(err)).replace(/^KaTeX parse error:\s*/, '');
    const chip = document.createElement('span');
    chip.className = 'md-math-error';
    chip.title = `${msg}\n${tex}`;
    const label = document.createElement('span');
    label.className = 'md-math-error-label';
    label.textContent = 'Math error';
    const src = document.createElement('code');
    src.className = 'md-math-error-src';
    src.textContent = tex;
    chip.append(label, src);
    el.replaceChildren(chip);
    el.classList.remove('is-rendered');
    el.classList.add('is-error');
  }
}
