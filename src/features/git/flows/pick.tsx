import type { App } from '@/core/app';
import { SuggestRow } from '@/features/core/suggestRows';
import { fuzzy } from '@/ui/primitives/fuzzy';
import { validateRefName } from './validate';

export interface PickItem<T> {
  value: T;
  title: string;
  /** Secondary text, searched together with the title. */
  note?: string;
  /** Right-aligned text such as a short hash. */
  aside?: string;
  icon?: string;
  /** Keeps the row at its position whatever the query is (the "create new" entries). */
  pinned?: boolean;
}

/**
 * Shows a picker and resolves to the chosen value. It never resolves when the user dismisses the
 * dialog, so a flow that awaits it simply ends.
 */
export function pick<T>(app: App, opts: { placeholder: string; items: PickItem<T>[] | ((query: string) => Promise<PickItem<T>[]>); emptyText?: string; /** The source filters by itself (a server-side search); skip the local fuzzy filter. */ noFilter?: boolean }): Promise<T> {
  return new Promise<T>((resolve) => {
    const filter = (all: PickItem<T>[], q: string): PickItem<T>[] => {
      const query = q.trim();
      if (!query) return all;
      const scored: { item: PickItem<T>; score: number }[] = [];
      const pinned: PickItem<T>[] = [];
      for (const item of all) {
        if (item.pinned) {
          pinned.push(item);
          continue;
        }
        const m = fuzzy(query, item.note ? `${item.title} ${item.note}` : item.title);
        if (m) scored.push({ item, score: m.score });
      }
      scored.sort((a, b) => b.score - a.score);
      return [...scored.map((s) => s.item), ...pinned];
    };
    const source = opts.items;
    app.ui.suggest<PickItem<T>>({
      placeholder: opts.placeholder,
      emptyText: opts.emptyText,
      items: async (q) => {
        const all = typeof source === 'function' ? await source(q) : source;
        return opts.noFilter ? all : filter(all, q);
      },
      render: (item, q) => {
        const m = q.trim() ? fuzzy(q.trim(), item.title) : null;
        return <SuggestRow icon={item.icon} title={item.title} ranges={m?.ranges} note={item.note} aside={item.aside} />;
      },
      onChoose: (item) => resolve(item.value),
      instructions: [
        { key: '↑↓', label: 'to navigate' },
        { key: '↵', label: 'to select' },
        { key: 'esc', label: 'to dismiss' },
      ],
    });
  });
}

/** Asks for a value until it validates or the user cancels. */
export async function promptValid(
  app: App,
  opts: { title: string; value?: string; placeholder?: string; confirmLabel?: string; validate?: (v: string) => string | null; allowEmpty?: boolean },
): Promise<string | null> {
  let value = opts.value ?? '';
  for (;;) {
    const answer = await app.ui.prompt({ title: opts.title, value, placeholder: opts.placeholder, confirmLabel: opts.confirmLabel });
    if (answer === null) return null;
    const trimmed = answer.trim();
    if (!trimmed && opts.allowEmpty) return '';
    const problem = (opts.validate ?? validateRefName)(trimmed);
    if (!problem) return trimmed;
    app.ui.notice(problem, { kind: 'error' });
    value = answer;
  }
}
