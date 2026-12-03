import type { PluginManifest } from '@/core/pluginApi';

export interface SamplePlugin {
  manifest: PluginManifest;
  /** Source of main.js. CommonJS style, so it runs through the same loader as user plugins. */
  main: string;
  /** What the sample demonstrates, shown in the plugins tab. */
  shows: string;
}

const WORD_GOAL = `// Word goal: shows the word count of the open note against a goal in the status bar.
module.exports = {
  onload(api) {
    api.addSettingTab([
      { key: 'goal', type: 'number', name: 'Word goal', description: 'Target length for a note.', default: 500, min: 1, step: 50 },
    ]);
    const item = api.workspace.addStatusBarItem({ order: 50 });
    item.el.dataset.plugin = 'word-goal';

    const update = () => {
      const path = api.workspace.activeFile();
      const cache = path ? api.metadata.getCache(path) : undefined;
      if (!cache) return item.setText('Word goal: open a note');
      const goal = Number(api.settings.get('goal')) || 500;
      const pct = Math.min(100, Math.round((cache.wordCount / goal) * 100));
      item.setText(cache.wordCount + ' / ' + goal + ' words (' + pct + '%)');
      item.el.style.color = cache.wordCount >= goal ? 'var(--text-success)' : '';
    };

    api.on('workspace:active-file', update);
    api.on('metadata:changed', (path) => path === api.workspace.activeFile() && update());
    api.settings.onChange(update);
    api.addCommand({ id: 'show', name: 'Show progress', run: () => { update(); api.notice(item.el.textContent); } });
    update();
  },
};
`;

const KANBAN_LITE = `// Kanban-lite: renders a \`\`\`board code block as columns of cards.
// One column per line: "Column: card one | card two".
module.exports = {
  onload(api) {
    const style = document.createElement('style');
    style.textContent = [
      '.kl-board { display: flex; gap: 12px; overflow-x: auto; margin: 8px 0; }',
      '.kl-col { flex: 1 0 140px; padding: 8px; border-radius: var(--radius-m); background: var(--bg-secondary); }',
      '.kl-title { margin-bottom: 6px; font-weight: 600; color: var(--text-muted); font-size: var(--font-size-ui); }',
      '.kl-card { margin-bottom: 6px; padding: 6px 8px; border: 1px solid var(--border); border-radius: var(--radius-s); background: var(--bg-primary); }',
    ].join('\\n');
    document.head.append(style);
    api.addCleanup(() => style.remove());

    api.registerCodeBlockProcessor('board', (source, el) => {
      const board = document.createElement('div');
      board.className = 'kl-board';
      for (const line of source.split('\\n')) {
        const i = line.indexOf(':');
        if (i < 1) continue;
        const col = document.createElement('div');
        col.className = 'kl-col';
        const title = document.createElement('div');
        title.className = 'kl-title';
        title.textContent = line.slice(0, i).trim();
        col.append(title);
        for (const text of line.slice(i + 1).split('|')) {
          if (!text.trim()) continue;
          const card = document.createElement('div');
          card.className = 'kl-card';
          card.textContent = text.trim();
          col.append(card);
        }
        board.append(col);
      }
      el.append(board);
    });
  },
};
`;

export const SAMPLE_PLUGINS: SamplePlugin[] = [
  {
    manifest: { id: 'word-goal', name: 'Word goal', version: '1.0.0', minAppVersion: '0.1.0', description: 'Shows the open note\'s word count against a goal in the status bar.', author: 'Tessera' },
    main: WORD_GOAL,
    shows: 'Status bar item, events, settings tab, command',
  },
  {
    manifest: { id: 'kanban-lite', name: 'Kanban-lite code block', version: '1.0.0', minAppVersion: '0.1.0', description: 'Renders a ```board code block as columns of cards.', author: 'Tessera' },
    main: KANBAN_LITE,
    shows: 'Markdown code block processor, cleanup',
  },
];

export function sampleFiles(s: SamplePlugin): { name: string; text: string }[] {
  return [
    { name: 'manifest.json', text: JSON.stringify(s.manifest, null, 2) + '\n' },
    { name: 'main.js', text: s.main },
  ];
}
