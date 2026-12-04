import type { App } from '@/core/app';
import { parseMarkdown } from '@/core/metadata/parse';
import { currentText } from '../shared/common';
import { applyLinkEdits, headingLinkEdits, renameHeadingInText } from './headingText';

export interface RenameResult {
  notes: number;
  links: number;
}

/** The smallest single replacement that turns `a` into `b`, so an open editor keeps its cursor and undo history. */
export function minimalEdit(a: string, b: string): { from: number; to: number; text: string } {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  return { from: pre, to: a.length - suf, text: b.slice(pre, b.length - suf) };
}

/**
 * Renames heading `index` of `path` and rewrites links to it, in this note and in every note that links here.
 * Returns null when the heading no longer matches `oldHeading` (the note changed under the prompt).
 */
export async function renameHeading(app: App, path: string, index: number, oldHeading: string, newHeading: string): Promise<RenameResult | null> {
  const text = await currentText(app, path);
  if (parseMarkdown(text).headings[index]?.heading !== oldHeading) return null;
  const renamed = renameHeadingInText(text, index, newHeading);
  if (renamed === null) return null;

  const selfLinks = (t: string) => [...parseMarkdown(t).links, ...parseMarkdown(t).embeds].filter((r) => r.path === '' || app.metadata.resolve(r.path, path) === path);
  const final = applyLinkEdits(renamed, headingLinkEdits(renamed, selfLinks(renamed), oldHeading, newHeading));
  const ed = app.workspace.activeEditor();
  if (ed && ed.path === path) {
    const e = minimalEdit(text, final);
    ed.replaceRange(e.text, ed.offsetToPos(e.from), ed.offsetToPos(e.to));
  } else {
    await app.vault.process(path, (cur) => {
      const r = renameHeadingInText(cur, index, newHeading);
      return r === null ? cur : applyLinkEdits(r, headingLinkEdits(r, selfLinks(r), oldHeading, newHeading));
    });
  }

  let notes = 0;
  let links = 0;
  for (const b of app.metadata.backlinks(path)) {
    if (b.source === path) continue;
    let changed = 0;
    await app.vault.process(b.source, (cur) => {
      const edits = headingLinkEdits(cur, b.refs, oldHeading, newHeading);
      changed = edits.length;
      return edits.length ? applyLinkEdits(cur, edits) : cur;
    });
    if (changed) {
      notes++;
      links += changed;
    }
  }
  return { notes, links };
}
