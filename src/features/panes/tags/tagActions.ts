import type { App } from '@/core/app';
import { searchState } from '../search/state';
import { isValidTagName, rewriteTagInText } from './tagLogic';

/** Runs a vault search for a tag in the Search pane. With `toggle`, adds or removes the tag term in the current query. */
export function searchTag(app: App, tag: string, toggle = false): void {
  const term = `tag:${tag}`;
  if (toggle) {
    const st = searchState(app);
    const parts = st.query().split(/\s+/).filter(Boolean);
    const next = parts.includes(term) ? parts.filter((p) => p !== term) : [...parts, term];
    st.setQuery(next.join(' '));
    app.workspace.revealPane('search');
    return;
  }
  window.dispatchEvent(new CustomEvent('tessera:search', { detail: { query: term } }));
  app.workspace.revealPane('search');
}

/** Asks for a new name, confirms with the number of affected notes, then rewrites the tag everywhere. */
export async function renameTagInVault(app: App, tag: string): Promise<void> {
  const bare = tag.replace(/^#/, '');
  const input = await app.ui.prompt({ title: `Rename #${bare}`, value: bare, confirmLabel: 'Rename' });
  if (input === null) return;
  const next = input.trim().replace(/^#/, '');
  if (!next || next.toLowerCase() === bare.toLowerCase()) return;
  if (!isValidTagName(next)) {
    app.ui.notice('Tag names use letters, numbers, "_", "-" and "/", and need at least one non-numeric character', { kind: 'error' });
    return;
  }
  const files = app.metadata.filesWithTag(tag);
  const ok = await app.ui.confirm({
    title: `Rename #${bare} to #${next}?`,
    message: `${files.length === 1 ? '1 note' : `${files.length} notes`} will change, including nested tags such as #${bare}/child. Tags in code blocks stay as they are.`,
    confirmLabel: 'Rename tag',
  });
  if (!ok) return;
  let changed = 0;
  let failed = 0;
  for (const path of files) {
    try {
      let touched = false;
      await app.vault.process(path, (text) => {
        const r = rewriteTagInText(text, bare, next);
        touched = r.changed > 0;
        return r.text;
      });
      if (touched) changed++;
    } catch (err) {
      failed++;
      console.error(`could not rename tag in ${path}`, err);
    }
  }
  app.ui.notice(
    failed ? `Renamed #${bare} in ${changed} notes, ${failed} failed` : `Renamed #${bare} to #${next} in ${changed} ${changed === 1 ? 'note' : 'notes'}`,
    failed ? { kind: 'error' } : undefined,
  );
}
