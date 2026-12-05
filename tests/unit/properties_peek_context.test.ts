// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest';
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { SettingsStore } from '@/core/settings';
import { AllPropertiesPane } from '@/features/panes/properties/AllPropertiesPane';

it('shows a date from the peeked note while its database remains active', async () => {
  const fs = new MemoryFS();
  const settings = new SettingsStore(fs);
  settings.set('editor', 'dateFormat', 'YYYY-MM-DD');
  settings.set('editor', 'relativeDates', false);
  const app = {
    fs, settings,
    workspace: { activeFile: () => 'Tracker.base', contextFile: () => 'Schedule.md', isMobile: () => false },
    metadata: {
      on: () => () => {}, propertyNames: () => new Map([['deadline', { type: 'date', count: 1 }]]),
      getCache: (path: string) => path === 'Schedule.md' ? { frontmatter: { deadline: '2026-06-17' } } : undefined,
    },
    ui: { menu: vi.fn() },
  } as unknown as App;
  const host = document.createElement('div');
  document.body.append(host);
  const dispose = render(() => createComponent(AllPropertiesPane, { app }), host);
  try { expect(host.textContent).toContain('2026-06-17'); }
  finally { dispose(); host.remove(); await settings.flush(); }
});
