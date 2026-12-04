import type { App } from '@/core/app';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { wsOf } from '@/ui/shell/leafMenu';
import { SuggestRow } from '../suggestRows';
import { BUILTIN_SETTINGS } from './settingsIndex';
import type { PaletteProvider } from './types';

interface SettingItem {
  tab: string;
  tabTitle: string;
  /** Row label; empty for an entry that opens a tab. */
  label: string;
  keywords?: string;
  anchor?: string;
  icon?: string;
  ranges?: [number, number][];
}

/**
 * Waits for the settings window to mount the row, then scrolls to it, focuses its control and flashes it.
 * The row is found by `anchor` when it has one, because a skin can relabel the row, and by its label otherwise.
 */
export function revealSettingRow(label: string, anchor?: string, timeout = 4000): void {
  const rows = () => [...document.querySelectorAll<HTMLElement>('.modal-settings .setting-row')];
  const find = () =>
    anchor
      ? document.querySelector<HTMLElement>(`.modal-settings ${anchor}`)?.closest<HTMLElement>('.setting-row') ?? undefined
      : rows().find((r) => r.querySelector('.setting-row-name')?.textContent?.trim() === label);
  const show = (row: HTMLElement) => {
    row.scrollIntoView({ block: 'center' });
    row.classList.add('is-palette-target');
    setTimeout(() => row.classList.remove('is-palette-target'), 1600);
    row.querySelector<HTMLElement>('input, select, button:not(.settings-reset), [tabindex]')?.focus({ preventScroll: true });
  };
  const now = find();
  if (now) return show(now);
  const obs = new MutationObserver(() => {
    const row = find();
    if (!row) return;
    obs.disconnect();
    // The tab may still be laying out; scroll after the frame that mounted it.
    requestAnimationFrame(() => show(row));
  });
  obs.observe(document.body, { childList: true, subtree: true });
  setTimeout(() => obs.disconnect(), timeout);
}

/** Settings by tab and row name. Choosing one opens its tab in the settings window and scrolls to the row. */
export function createSettingsProvider(app: App): PaletteProvider<SettingItem> {
  const tabs = wsOf(app).settingsTabList();
  const title = new Map(tabs.map((t) => [t.id, t.title]));
  const all: SettingItem[] = [
    ...tabs.map((t) => ({ tab: t.id, tabTitle: t.title, label: '', icon: t.icon })),
    ...BUILTIN_SETTINGS.filter((e) => title.has(e.tab)).map((e) => ({ tab: e.tab, tabTitle: title.get(e.tab)!, label: e.label, keywords: e.keywords, anchor: e.anchor })),
  ];
  const text = (s: SettingItem) => s.label || s.tabTitle;

  return {
    query(q0) {
      const q = q0.trim();
      if (!q) return { sections: [{ id: 'settings', items: all }], matches: all.length, total: all.length };
      const scored = all.flatMap((s) => {
        // Words of the tab name also match its rows, so "editor tab" finds the Tab size row.
        const m = fuzzy(q, text(s));
        const viaTab = !m && s.label ? fuzzy(q, `${s.tabTitle} ${s.label} ${s.keywords ?? ''}`) : null;
        const hit = m ?? viaTab;
        return hit ? [{ ...s, ranges: m ? m.ranges : undefined, score: hit.score + (s.label ? 0 : 4) }] : [];
      });
      scored.sort((a, b) => b.score - a.score);
      return { sections: [{ id: 'settings', items: scored }], matches: scored.length, total: all.length };
    },
    render: (it) => (
      <SuggestRow
        icon={it.label ? 'sliders-horizontal' : (it.icon ?? 'settings')}
        title={text(it)}
        ranges={it.ranges}
        note={it.label ? undefined : 'Settings tab'}
        aside={it.label ? <span class="sg-badge">{it.tabTitle}</span> : undefined}
      />
    ),
    choose(it) {
      app.ui.openSettings(it.tab);
      if (it.label) revealSettingRow(it.label, it.anchor);
    },
    emptyText: 'No matching settings',
    noun: 'settings',
    hints: [{ key: '↵', label: 'open' }],
  };
}
