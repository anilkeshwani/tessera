import { For } from 'solid-js';
import { render } from 'solid-js/web';
import { EditorView } from '@codemirror/view';
import '@/styles/tokens.css';
import { markdownFeature } from '@/editor';
import { createMockApp } from './mockApp';
import { SAMPLE_NOTES } from './sample';

declare global {
  interface Window {
    fixture: Awaited<ReturnType<typeof createMockApp>> & { ready: boolean };
  }
}

const params = new URLSearchParams(location.search);
const file = params.get('file') ?? 'Welcome.md';
const mode = params.get('mode') ?? 'live';
if (params.get('theme') === 'dark') document.documentElement.className = 'theme-dark';
if (params.get('mobile')) document.body.classList.add('is-mobile');

const big = params.get('big');
const files: Record<string, string> = { ...SAMPLE_NOTES };
if (big) {
  const lines: string[] = [];
  for (let i = 0; i < Number(big); i++) {
    if (i % 40 === 0) lines.push(`## Section ${i / 40}`);
    else if (i % 4 === 0) lines.push('');
    else if (i % 7 === 0) lines.push(`- item ${i} with **bold** and [[Welcome]] and #tag${i % 5}`);
    else lines.push(`Line ${i} has some *emphasis*, \`code\` and a [link](https://example.com/${i}) to read.`);
  }
  files['Big.md'] = lines.join('\n');
}

const fx = await createMockApp(files);
markdownFeature.setup(fx.app);
document.addEventListener('keydown', (e) => fx.app.commands.handleKeydown(e));
if (params.get('mobile')) fx.setMobile(true);
const leaf = fx.createLeaf({ type: 'markdown', file, state: { mode } });
const def = fx.views.get('markdown')!;

render(
  () => (
    <div style={{ display: 'flex', 'flex-direction': 'column', height: '100vh' }}>
      <div style={{ flex: 1, 'min-height': 0 }}>{def.component({ leaf })}</div>
      <div class="fixture-status" style={{ height: '24px', 'font-size': '12px', padding: '0 12px', color: 'var(--text-muted)', 'border-top': '1px solid var(--border)', display: 'flex', 'align-items': 'center', 'justify-content': 'flex-end', background: 'var(--bg-secondary)' }}>
        <For each={fx.status()}>{(s) => <>{s.component() as never}</>}</For>
      </div>
      <div id="mobile-toolbar-slot" />
    </div>
  ),
  document.getElementById('app')!,
);
document.body.style.margin = '0';
document.body.style.background = 'var(--bg-primary)';
window.fixture = Object.assign(fx, { ready: true });
(window as unknown as { findView: (el: Element) => EditorView | null }).findView = (el) => EditorView.findFromDOM(el as HTMLElement);
