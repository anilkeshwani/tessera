import { For, Show } from 'solid-js';
import type { App, Feature } from '@/core/app';
import { hotkeyLabel, type Command } from '@/core/commands';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { Kbd } from '@/ui/primitives/controls';
import { Icon } from '@/ui/Icon';
import { SuggestRow } from './suggestRows';

interface PaletteData {
  pinned: string[];
  recent: string[];
}

interface Item {
  cmd: Command;
  ranges?: [number, number][];
  pinned: boolean;
}

export function paletteData(app: App): PaletteData {
  const d = app.settings.data<Partial<PaletteData>>('command-palette', {});
  return { pinned: d.pinned ?? [], recent: d.recent ?? [] };
}

export function openCommandPalette(app: App): void {
  const data = paletteData(app);
  const available = app.commands.available();
  const pinned = new Set(data.pinned);
  const recentRank = new Map(data.recent.map((id, i) => [id, i]));

  const items = (query: string): Item[] => {
    const q = query.trim();
    if (!q) {
      const rank = (c: Command) => (pinned.has(c.id) ? -1000 + data.pinned.indexOf(c.id) : recentRank.get(c.id) ?? 1000);
      return [...available]
        .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
        .map((cmd) => ({ cmd, pinned: pinned.has(cmd.id) }));
    }
    const out: (Item & { score: number })[] = [];
    for (const cmd of available) {
      const m = fuzzy(q, cmd.name);
      if (!m) continue;
      const r = recentRank.get(cmd.id);
      // Recent commands rank higher; shorter names win among equal matches.
      const score = m.score + (r !== undefined ? 30 - Math.min(r, 25) : 0) + (pinned.has(cmd.id) ? 10 : 0) - cmd.name.length * 0.1;
      out.push({ cmd, ranges: m.ranges, pinned: pinned.has(cmd.id), score });
    }
    return out.sort((a, b) => b.score - a.score);
  };

  app.ui.suggest<Item>({
    placeholder: 'Type a command...',
    items,
    render: (it) => (
      <SuggestRow
        icon={it.cmd.icon}
        title={it.cmd.name}
        ranges={it.ranges}
        aside={
          <>
            <Show when={it.pinned}>
              <Icon name="pin" size={13} class="sg-pin" />
            </Show>
            <For each={app.commands.hotkeysFor(it.cmd.id)}>{(h) => <Kbd>{hotkeyLabel(h)}</Kbd>}</For>
          </>
        }
      />
    ),
    onChoose: (it) => {
      const recent = [it.cmd.id, ...data.recent.filter((id) => id !== it.cmd.id)].slice(0, 20);
      app.settings.setData('command-palette', { ...data, recent });
      // Let the palette close and restore focus before the command runs.
      setTimeout(() => app.commands.execute(it.cmd.id), 0);
    },
    instructions: [
      { key: '↑↓', label: 'navigate' },
      { key: '↵', label: 'run' },
      { key: 'esc', label: 'dismiss' },
    ],
    emptyText: 'No matching commands',
  });
}

export const commandPaletteFeature: Feature = {
  id: 'command-palette',
  name: 'Command palette',
  description: 'Run any command from the keyboard.',
  core: true,
  setup(app) {
    const offs = [
      app.commands.register({ id: 'command-palette:open', name: 'Open command palette', icon: 'command', hotkeys: [{ modifiers: ['Mod'], key: 'p' }], run: () => openCommandPalette(app) }),
      app.workspace.registerRibbonAction({ id: 'command-palette', title: 'Open command palette', icon: 'command', order: 90, onClick: () => openCommandPalette(app) }),
    ];
    return () => offs.forEach((o) => o());
  },
};
