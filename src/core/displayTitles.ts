import { createSignal, untrack } from 'solid-js';
import MarkdownIt from 'markdown-it';
import type { Token } from 'markdown-it';
import type { App } from './app';
import type { FileCache } from './metadata/types';
import { basename, isMarkdown, stem } from './path';
import { prepareFuzzy, type PreparedFuzzy } from './search/fuzzy';

export interface TitleRecord {
  text: string;
  source: 'property' | 'heading';
  prepared: PreparedFuzzy;
}

export class DisplayTitles {
  private cache = new Map<string, TitleRecord>();
  private signal = createSignal(0);
  readonly version = this.signal[0];
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private work: ReturnType<typeof setTimeout> | undefined;
  private offs: (() => void)[];
  private md = new MarkdownIt({ html: true });
  private stopped = false;
  readonly source: string;
  readonly property: string;

  constructor(private app: App) {
    this.md.inline.ruler.before('link', 'title_wikilink', (state, silent) => {
      const match = /^!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/.exec(state.src.slice(state.pos));
      if (!match) return false;
      if (!silent) state.push('text', '', 0).content = match[2] ?? match[1];
      state.pos += match[0].length;
      return true;
    });
    this.source = app.settings.store.files.displayTitleSource ?? 'filename';
    this.property = app.settings.store.files.displayTitleProperty?.trim() || 'title';
    this.offs = [
      app.metadata.on('changed', (path, cache) => this.update(path, cache)),
      app.metadata.on('deleted', (path) => { if (this.cache.delete(path)) this.bump(); }),
      app.vault.on('rename', (_, old) => { if (this.cache.delete(old)) this.bump(); }),
    ];
    const entries = app.vault.all();
    const warm = () => {
      const start = performance.now();
      let next: IteratorResult<import('./vault').VaultEntry>;
      while (!(next = entries.next()).done) {
        const e = next.value;
        if (!e.isFolder && isMarkdown(e.path)) this.update(e.path, app.metadata.getCache(e.path));
        if (performance.now() - start >= 4) {
          this.work = setTimeout(warm, 0);
          return;
        }
      }
      this.bump();
    };
    void app.metadata.ready.then(() => { if (!this.stopped) this.work = setTimeout(warm, 0); });
  }

  stripMarkdown(text: string): string {
    const flatten = (tokens: Token[]): string => tokens.map((t) => {
      if (t.children) return flatten(t.children);
      if (t.type === 'text' || t.type === 'code_inline') return t.content;
      if (t.type === 'softbreak' || t.type === 'hardbreak') return ' ';
      return '';
    }).join('');
    return flatten(this.md.parseInline(text, {})).trim();
  }

  private update(path: string, cache: FileCache | undefined): void {
    if (this.stopped || !isMarkdown(path)) return;
    let text = '';
    let source: TitleRecord['source'] = 'property';
    if (this.source === 'property' || this.source === 'property-heading') {
      const value = cache?.frontmatter?.[this.property];
      if (typeof value === 'string') text = value.trim().replace(/\s+/g, ' ');
    }
    if (!text && (this.source === 'heading' || this.source === 'property-heading')) {
      source = 'heading';
      const heading = cache?.headings.find((h) => h.level === 1);
      if (heading) text = this.stripMarkdown(heading.heading);
    }
    const old = this.cache.get(path);
    if (old?.text === text && old.source === source) return;
    if (text) this.cache.set(path, { text, source, prepared: prepareFuzzy(text) });
    else if (!this.cache.delete(path)) return;
    this.bump();
  }

  private bump(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.signal[1]((v) => v + 1);
      for (const fn of this.listeners) fn();
    }, 80);
  }

  record(path: string): TitleRecord | undefined {
    this.version();
    return this.peek(path);
  }

  peek(path: string): TitleRecord | undefined {
    return this.cache.get(path);
  }

  displayTitle = (path: string): string => {
    return this.record(path)?.text ?? this.app.vault.get(path)?.[isMarkdown(path) ? 'stem' : 'name'] ?? (isMarkdown(path) ? stem(path) : basename(path));
  };

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  dispose(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    clearTimeout(this.work);
    for (const off of this.offs) off();
    this.listeners.clear();
    this.cache.clear();
  }
}

export function installDisplayTitles(app: App, set: (titles: DisplayTitles | undefined) => void): () => void {
  let current: DisplayTitles | undefined;
  let config = '';
  const update = () => {
    const f = app.settings.store.files;
    const key = `${f.displayTitleSource ?? 'filename'}\n${f.displayTitleProperty ?? 'title'}`;
    if (key === config) return;
    config = key;
    current?.dispose();
    current = f.displayTitleSource && f.displayTitleSource !== 'filename' ? new DisplayTitles(app) : undefined;
    set(current);
  };
  untrack(update);
  const off = app.settings.onChange(update);
  const menu = app.workspace.registerFileMenu((paths) => paths.length === 1 && current?.record(paths[0]) ? [{
    label: 'Edit title', icon: 'text-cursor-input',
    onClick: () => void import('./editDisplayTitle').then((m) => m.editDisplayTitle(app, paths[0])),
  }] : []);
  return () => { off(); menu(); current?.dispose(); set(undefined); };
}
