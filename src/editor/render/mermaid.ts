import { mermaidThemeVariables } from '@/ui/mermaidTheme';

type Mermaid = typeof import('mermaid').default;

let mermaidLoad: Promise<Mermaid> | null = null;
let initializedKey: string | null = null;
let counter = 0;
const live = new Map<HTMLElement, string>();
let observer: MutationObserver | null = null;
let lastSeen: string | null = null;

function currentKey(doc: Document): string {
  const dark = doc.documentElement.classList.contains('theme-dark') || !!doc.body?.classList.contains('theme-dark');
  const css = getComputedStyle(doc.body ?? doc.documentElement);
  return JSON.stringify([dark, mermaidThemeVariables((n) => css.getPropertyValue(n))]);
}

/** Re-renders mounted diagrams when the theme class, accent or CSS variables change. */
function watchTheme(doc: Document): void {
  if (observer || typeof MutationObserver === 'undefined') return;
  lastSeen = currentKey(doc);
  observer = new MutationObserver(() => {
    const key = currentKey(doc);
    if (key === lastSeen) return;
    lastSeen = key;
    for (const [el, src] of [...live]) {
      if (!el.isConnected) live.delete(el);
      else void renderMermaid(src, el);
    }
  });
  const opts = { attributes: true, attributeFilter: ['class', 'style'] };
  observer.observe(doc.documentElement, opts);
  if (doc.body) observer.observe(doc.body, opts);
}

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
    // The theme class lives on <html>; check <body> too for hosts that put it there.
    const dark = doc.documentElement.classList.contains('theme-dark') || !!doc.body?.classList.contains('theme-dark');
    const css = getComputedStyle(doc.body ?? doc.documentElement);
    const themeVariables = mermaidThemeVariables((n) => css.getPropertyValue(n));
    const key = JSON.stringify([dark, themeVariables]);
    if (key !== initializedKey) {
      mermaid.initialize({ startOnLoad: false, theme: dark ? 'dark' : 'default', themeVariables: { darkMode: dark, ...themeVariables }, securityLevel: 'strict' });
      initializedKey = key;
    }
    const { svg, bindFunctions } = await mermaid.render(id, source);
    // Mermaid sanitizes labels itself under securityLevel "strict"; DOMPurify would strip the SVG styles it needs.
    el.innerHTML = svg;
    bindFunctions?.(el);
    el.classList.remove('is-error');
    el.classList.add('is-rendered');
    live.set(el, source);
    watchTheme(doc);
  } catch (err) {
    // Mermaid leaves its scratch element behind when parsing fails.
    doc.getElementById(id)?.remove();
    doc.getElementById('d' + id)?.remove();
    showFallback(el, source, err);
  }
}
