import { Show } from 'solid-js';
import type { App } from '@/core/app';
import type { Command } from '@/core/commands';
import { Icon } from '@/ui/Icon';
import { KeyCombo } from '@/ui/KeyCombo';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { paletteData } from '../commandPalette';
import { SuggestRow } from '../suggestRows';
import { pushRecent, RECENT_SHOWN } from './recents';
import type { PaletteProvider } from './types';

export interface CommandItem {
  cmd: Command;
  ranges?: [number, number][];
  pinned: boolean;
}

/** Queries up to this long keep the "Recently used" section; longer ones rank every match together. */
export const SECTIONED_QUERY_MAX = 3;

export function createCommandsProvider(app: App): PaletteProvider<CommandItem> {
  const data = paletteData(app);
  const available = app.commands.available();
  const byId = new Map(available.map((c) => [c.id, c]));
  const pinned = new Set(data.pinned);
  const recentRank = new Map(data.recent.map((id, i) => [id, i]));
  const recentCommands = (): Command[] => data.recent.map((id) => byId.get(id)).filter((c): c is Command => !!c);
  const item = (cmd: Command, ranges?: [number, number][]): CommandItem => ({ cmd, ranges, pinned: pinned.has(cmd.id) });

  const idle = (): { recent: CommandItem[]; rest: CommandItem[] } => {
    const recent = recentCommands().slice(0, RECENT_SHOWN);
    const shown = new Set(recent.map((c) => c.id));
    const pin = (c: Command) => (pinned.has(c.id) ? data.pinned.indexOf(c.id) : 1e6);
    const rest = available.filter((c) => !shown.has(c.id)).sort((a, b) => pin(a) - pin(b) || a.name.localeCompare(b.name));
    return { recent: recent.map((c) => item(c)), rest: rest.map((c) => item(c)) };
  };

  return {
    query(q0) {
      const q = q0.trim();
      if (!q) {
        const { recent, rest } = idle();
        return {
          sections: [{ id: 'recent', label: 'Recently used', items: recent }, { id: 'commands', label: 'Commands', items: rest }],
          matches: available.length,
          total: available.length,
        };
      }
      const scored: (CommandItem & { score: number })[] = [];
      for (const cmd of available) {
        const m = fuzzy(q, cmd.name);
        if (!m) continue;
        const r = recentRank.get(cmd.id);
        // Recent commands rank higher; shorter names win among equal matches.
        const score = m.score + (r !== undefined ? 30 - Math.min(r, 25) : 0) + (pinned.has(cmd.id) ? 10 : 0) - cmd.name.length * 0.1;
        scored.push({ ...item(cmd, m.ranges), score });
      }
      scored.sort((a, b) => b.score - a.score);
      if (q.length > SECTIONED_QUERY_MAX) return { sections: [{ id: 'commands', items: scored }], matches: scored.length, total: available.length };
      const recent = scored.filter((x) => recentRank.has(x.cmd.id)).sort((a, b) => recentRank.get(a.cmd.id)! - recentRank.get(b.cmd.id)!).slice(0, RECENT_SHOWN);
      const shown = new Set(recent);
      return {
        sections: [{ id: 'recent', label: 'Recently used', items: recent }, { id: 'commands', label: 'Commands', items: scored.filter((x) => !shown.has(x)) }],
        matches: scored.length,
        total: available.length,
      };
    },
    render: (it) => (
      <SuggestRow
        icon={it.cmd.icon}
        title={it.cmd.name}
        category
        ranges={it.ranges}
        aside={
          <>
            <Show when={it.pinned}>
              <Icon name="pin" size={13} class="sg-pin" />
            </Show>
            <Show when={app.commands.primaryBinding(it.cmd.id)}>{(b) => <KeyCombo commands={app.commands} sequence={b().key} />}</Show>
          </>
        }
      />
    ),
    choose(it) {
      const d = paletteData(app);
      app.settings.setData('command-palette', { ...d, recent: pushRecent(d.recent, it.cmd.id) });
      // Let the palette close and restore focus before the command runs.
      setTimeout(() => app.commands.execute(it.cmd.id), 0);
    },
    emptyText: 'No matching commands',
    noun: 'commands',
    hints: [{ key: '↵', label: 'run' }],
  };
}
