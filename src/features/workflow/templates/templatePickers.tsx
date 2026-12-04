import type { App } from '@/core/app';
import { isMarkdown, normalizePath } from '@/core/path';
import { yieldTask } from '@/core/yieldTask';
import { SuggestRow } from '@/features/core/suggestRows';
import { Button } from '@/ui/primitives/controls';
import { fuzzy } from '@/ui/primitives/fuzzy';
import './templates.css';

type Choice = { path: string; title: string; icon: string };

export function pickTemplatePath(app: App, onChoose: (path: string) => void): void {
  const folder = normalizePath(app.settings.store.templates.folder);
  if (!folder) {
    app.ui.notice('Choose a template folder in Settings > Templates first.');
    return;
  }
  const choices: Choice[] = [];
  const visit = (path: string) => {
    for (const entry of app.vault.childrenOf(path)) {
      if (entry.isFolder) visit(entry.path);
      else if (isMarkdown(entry.path)) choices.push({ path: entry.path, title: entry.path, icon: 'layout-template' });
    }
  };
  visit(folder);
  choosePath(app, choices, 'Choose a template', onChoose);
}

export function pickTemplateFolder(app: App, onChoose: (path: string) => void): void {
  const choices: Choice[] = [{ path: '', title: 'Vault folder', icon: 'folder' }];
  for (const entry of app.vault.all()) if (entry.isFolder) choices.push({ path: entry.path, title: entry.path, icon: 'folder' });
  choosePath(app, choices, 'Choose a folder', onChoose, true);
}

function choosePath(app: App, choices: Choice[], placeholder: string, onChoose: (path: string) => void, allowFolder = false): void {
  choices.sort((a, b) => a.path.localeCompare(b.path));
  let generation = 0;
  app.ui.suggest({
    placeholder,
    items: async (query) => {
      const current = ++generation;
      const q = query.trim();
      if (!q) return choices;
      const hits: { choice: Choice; score: number }[] = [];
      let slice = performance.now();
      for (const choice of choices) {
        const match = fuzzy(q, choice.title);
        if (match) hits.push({ choice, score: match.score });
        if (performance.now() - slice >= 8) {
          await yieldTask();
          if (generation !== current) return [];
          slice = performance.now();
        }
      }
      hits.sort((a, b) => b.score - a.score);
      const result = hits.slice(0, 100).map((h) => h.choice);
      const path = normalizePath(q);
      if (allowFolder && path && !choices.some((c) => c.path.toLowerCase() === path.toLowerCase())) {
        result.unshift({ path, title: `Use folder "${path}"`, icon: 'folder-plus' });
      }
      return result;
    },
    render: (choice, query) => <SuggestRow title={choice.title} icon={choice.icon} ranges={fuzzy(query, choice.title)?.ranges} />,
    onChoose: (choice) => onChoose(choice.path),
    emptyText: allowFolder ? 'No matching folders' : 'No templates in the template folder',
    instructions: [{ key: '↵', label: 'choose' }, { key: 'esc', label: 'cancel' }],
  });
}

export function TemplatePicker(props: { app: App; value: string; label: string; empty?: string; onChange: (path: string) => void }) {
  return <Button class="dt-picker" icon="layout-template" aria-label={props.label} aria-haspopup="dialog" onClick={() => pickTemplatePath(props.app, props.onChange)}>
    <span>{props.value || props.empty || 'Choose a template'}</span>
  </Button>;
}
