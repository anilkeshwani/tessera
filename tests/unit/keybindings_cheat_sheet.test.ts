// @vitest-environment happy-dom
import { createComponent } from 'solid-js';
import { render } from 'solid-js/web';
import { describe, expect, it } from 'vitest';
import type { App } from '@/core/app';
import { CommandRegistry } from '@/core/commands';
import { CheatSheet } from '@/features/core/keybindings/CheatSheet';

describe('cheat sheet platform switch', () => {
  it.each(['mac', 'windows'] as const)('includes command hotkeys and user overrides from %s', (os) => {
    const commands = new CommandRegistry({ os });
    commands.register({ id: 'git:next-change', name: 'Next change', hotkeys: [{ key: 'F7', modifiers: [] }] });
    commands.register({ id: 'git:previous-change', name: 'Previous change', hotkeys: [{ key: 'F7', modifiers: ['Shift'] }] });
    commands.register({ id: 'extension:custom', name: 'Custom', hotkeys: [{ key: 'j', modifiers: ['Mod'] }] });
    commands.setUserRules([{ key: 'Mod+j', command: '-extension:custom' }, { key: 'Mod+k', command: 'extension:custom' }]);
    const host = document.createElement('div');
    document.body.append(host);
    const dispose = render(() => createComponent(CheatSheet, { app: { commands } as App, back: () => {} }), host);
    try {
      for (const button of host.querySelectorAll<HTMLButtonElement>('.kb-segmented button')) {
        button.click();
        const rows = [...host.querySelectorAll('.kb-cheat-item')];
        expect(rows).toHaveLength(3);
        expect(rows.find((r) => r.textContent?.includes('Next change'))?.textContent).toContain('F7');
        expect(rows.find((r) => r.textContent?.includes('Previous change'))?.textContent).toMatch(/(?:⇧|Shift).*F7/);
        expect(rows.find((r) => r.textContent?.includes('Custom'))?.textContent).toMatch(/K/i);
      }
      commands.register({ id: 'extension:late', name: 'Later command', hotkeys: [{ key: 'F8', modifiers: [] }] });
      expect(host.textContent).toContain('Later command');
      expect(host.textContent).toContain('F8');
    } finally {
      dispose();
      host.remove();
    }
  });
});
