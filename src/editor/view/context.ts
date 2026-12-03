import type { Accessor, Setter } from 'solid-js';
import type { App } from '@/core/app';
import type { DocRegistry } from '../doc/registry';

export interface EditorStats {
  words: number;
  chars: number;
  /** True when the counts describe the selection. */
  selection: boolean;
}

/** Per-vault state of the Markdown feature, created in `setup` and passed to every view. */
export interface EditorFeatureContext {
  app: App;
  docs: DocRegistry;
  stats: Accessor<EditorStats | null>;
  setStats: Setter<EditorStats | null>;
}

const CJK = /[぀-ヿ㐀-䶿一-鿿가-힯豈-﫿]/g;

/** Words count Latin-style tokens plus each CJK character, like most CJK-aware counters. */
export function countWords(text: string): number {
  const cjk = text.match(CJK)?.length ?? 0;
  const rest = text.replace(CJK, ' ');
  const words = rest.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu)?.length ?? 0;
  return words + cjk;
}

/** Strips frontmatter so counts describe the note body. */
export function bodyText(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(text);
  return m ? text.slice(m[0].length) : text;
}
