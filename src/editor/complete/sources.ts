import type { Completion, CompletionContext, CompletionResult, CompletionSource } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import type { App } from '@/core/app';
import { fuzzyMatch } from '../deps';
import { ctxOf } from '../live/context';
import { CALLOUT_TYPE_NAMES } from '../syntax/patterns';
import { folderNote } from '@/core/folderNotes';
import { yieldTask } from '@/core/yieldTask';
import { fuzzyMatchPrepared, prepareFuzzy, prepareFuzzyQuery, type PreparedFuzzy } from '@/core/search/fuzzy';
import { formatLink } from '@/core/links';

interface LinkCandidate {
  path: string;
  /** Text matched against: file stem, alias or name with extension. */
  text: string;
  alias?: string;
  markdown: boolean;
  folder?: boolean;
  prepared?: PreparedFuzzy;
  preparedPath?: PreparedFuzzy;
}

/** Candidate list cached briefly so a burst of keystrokes does not rescan the vault. */
function candidateCache(app: App): () => LinkCandidate[] {
  let cached: LinkCandidate[] | null = null;
  let at = 0;
  return () => {
    const now = Date.now();
    if (cached && now - at < 3000) return cached;
    const out: LinkCandidate[] = [];
    for (const e of app.vault.files()) {
      const md = e.ext === 'md' || e.ext === 'markdown';
      const text = md ? e.stem : e.name;
      out.push({ path: e.path, text, markdown: md, prepared: prepareFuzzy(text) });
      if (md) for (const a of app.metadata.aliases(e.path)) out.push({ path: e.path, text: a, alias: a, markdown: true, prepared: prepareFuzzy(a) });
    }
    for (const e of app.vault.folders()) out.push({ path: e.path, text: `${e.name}/`, markdown: false, folder: true });
    cached = out;
    at = now;
    return out;
  };
}

function folderOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

/** Replaces `[[query` (and an auto-closed `]]` right after the cursor) with generated link text. */
function linkApply(app: App, sourcePath: string, target: string, subpath?: string, alias?: string) {
  return (view: EditorView, _c: Completion, from: number, to: number) => {
    const open = from - 2;
    const after = view.state.sliceDoc(to, to + 2);
    const end = after === ']]' ? to + 2 : to;
    const title = !subpath && !alias && app.settings.store.files.insertTitleAsLinkText ? app.titles?.get()?.peek(target)?.text : undefined;
    const markdownTitle = title && (!app.settings.store.files.useWikilinks || /[\[\]]/.test(title));
    const link = markdownTitle
      ? formatLink(target, sourcePath, { ...app.settings.store.files, useWikilinks: false }, false, subpath, title.replace(/[\\\[\]`*_<>]/g, '\\$&'))
      : app.metadata.generateLink(target, sourcePath, subpath, alias ?? title);
    view.dispatch({ changes: { from: open, to: end, insert: link }, selection: { anchor: open + link.length }, userEvent: 'input.complete' });
  };
}

const MAX = 50;

export function linkSource(app: App): CompletionSource {
  const candidates = candidateCache(app);
  let previous: { all: LinkCandidate[]; query: string; matches: LinkCandidate[]; titles: unknown; version: number } | undefined;
  return (cx: CompletionContext): CompletionResult | null | Promise<CompletionResult | null> => {
    const m = cx.matchBefore(/\[\[[^[\]]*$/);
    if (!m) return null;
    const query = m.text.slice(2);
    if (query.includes('|')) return null;
    const from = m.from + 2;
    const sourcePath = ctxOf(cx.state).path();
    const hash = query.indexOf('#');
    if (hash >= 0 || query.startsWith('^^')) return subpathCompletions(app, cx, query, from, sourcePath);
    const all = candidates();
    const titles = app.titles?.get();
    const version = titles?.version() ?? -1;
    const list = previous?.all === all && previous.titles === titles && previous.version === version && previous.query && query.startsWith(previous.query) ? previous.matches : all;
    const pq = query ? prepareFuzzyQuery(query) : undefined;
    const scored: { c: LinkCandidate; score: number }[] = [];
    const score = (c: LinkCandidate) => {
      if (!query) {
        if ((c.markdown && !c.alias) || c.folder) scored.push({ c, score: 0 });
      } else {
        const title = !c.alias && !c.folder && titles?.peek(c.path);
        const fm = fuzzyMatchPrepared(pq!, title ? title.prepared : (c.prepared ??= prepareFuzzy(c.text)))
          ?? (title && title.text !== c.text ? fuzzyMatchPrepared(pq!, (c.prepared ??= prepareFuzzy(c.text))) : null)
          ?? (c.alias ? null : fuzzyMatchPrepared(pq!, (c.preparedPath ??= prepareFuzzy(c.path))));
        if (fm) scored.push({ c, score: fm.score + (c.markdown ? 0.5 : 0) });
      }
    };
    const result = (): CompletionResult => {
      previous = { all, query, matches: scored.map(({ c }) => c), titles, version };
      scored.sort((a, b) => b.score - a.score);
      const matches = [...scored.filter(({ c }) => !c.folder).slice(0, MAX), ...scored.filter(({ c }) => c.folder).slice(0, 10)];
      const options: Completion[] = matches.map(({ c }, i) => ({
        label: (!c.alias && !c.folder && titles?.peek(c.path)?.text) || c.text,
        detail: c.alias ? `alias of ${c.path.replace(/\.md$/, '')}` : !c.folder && titles?.peek(c.path) ? c.path : folderOf(c.path),
        type: c.folder ? 'folder' : c.markdown ? 'note' : 'file',
        boost: -i,
        apply: linkApply(app, sourcePath, c.path, undefined, c.alias),
      }));
      if (query.trim() && !app.metadata.resolve(query.trim(), sourcePath)) {
        options.push({ label: query.trim(), detail: 'Link to a new note', type: 'new-note', boost: -1000, apply: (view, _c, f, t) => {
          const after = view.state.sliceDoc(t, t + 2);
          const end = after === ']]' ? t + 2 : t;
          const text = `[[${query.trim()}]]`;
          view.dispatch({ changes: { from: f - 2, to: end, insert: text }, selection: { anchor: f - 2 + text.length } });
        } });
      }
      return { from, options, filter: false };
    };
    if (list.length < 1000) {
      list.forEach(score);
      return result();
    }
    return (async () => {
      for (let i = 0; i < list.length; i++) {
        if (i % 500 === 0) {
          await yieldTask();
          if (cx.aborted) return null;
        }
        score(list[i]);
      }
      return result();
    })();
  };
}

function subpathCompletions(app: App, cx: CompletionContext, query: string, from: number, sourcePath: string): CompletionResult | null {
  const options: Completion[] = [];
  if (query.startsWith('^^')) {
    // Vault-wide block search: bounded result count, only once the user typed something.
    const q = query.slice(2);
    if (!q) return { from, options: [], filter: false };
    for (const e of app.vault.markdownFiles()) {
      const cache = app.metadata.getCache(e.path);
      if (!cache) continue;
      for (const s of cache.sections) {
        if (s.type !== 'paragraph' && s.type !== 'list') continue;
        if (options.length >= MAX) break;
        const text = (s.id ?? '') + ' ' + e.stem;
        if (s.id && fuzzyMatch(q, text)) options.push({ label: `${e.stem}#^${s.id}`, type: 'block', apply: linkApply(app, sourcePath, e.path, `#^${s.id}`) });
      }
      if (options.length >= MAX) break;
    }
    return { from, options, filter: false };
  }
  const hash = query.indexOf('#');
  const note = query.slice(0, hash);
  const sub = query.slice(hash + 1);
  let target = note ? app.metadata.resolve(note, sourcePath) : sourcePath;
  if (target && app.vault.get(target)?.isFolder) target = folderNote(app.vault, app.settings.store.files, target);
  if (!target) return null;
  const cache = app.metadata.getCache(target);
  if (!cache) return null;
  const subFrom = from + hash + 1;
  if (sub.startsWith('^')) {
    const q = sub.slice(1);
    for (const id of Object.keys(cache.blocks)) {
      if (q && !fuzzyMatch(q, id)) continue;
      options.push({ label: `^${id}`, type: 'block', apply: linkApply(app, sourcePath, target, `#^${id}`) });
    }
    return { from: subFrom, options, filter: false };
  }
  for (const h of cache.headings) {
    if (sub && !fuzzyMatch(sub, h.heading)) continue;
    options.push({ label: h.heading, detail: 'H' + h.level, type: 'heading', apply: linkApply(app, sourcePath, target, `#${h.heading}`) });
  }
  return { from: subFrom, options, filter: false };
}

export function tagSource(app: App): CompletionSource {
  return (cx) => {
    const m = cx.matchBefore(/(?:^|[\s(])#[\p{L}\p{N}_\-/]*$/u);
    if (!m) return null;
    const hashAt = m.from + m.text.indexOf('#');
    const line = cx.state.doc.lineAt(hashAt);
    if (hashAt === line.from && /^#+\s/.test(line.text)) return null;
    const q = m.text.slice(m.text.indexOf('#') + 1);
    if (!q && !cx.explicit) return null;
    const scored: { tag: string; count: number; score: number }[] = [];
    for (const [tag, count] of app.metadata.tagCounts()) {
      const body = tag.slice(1);
      const fm = q ? fuzzyMatch(q, body) : { score: 0, ranges: [] };
      if (fm) scored.push({ tag: body, count, score: fm.score });
    }
    scored.sort((a, b) => b.score - a.score || b.count - a.count);
    return {
      from: hashAt + 1,
      options: scored.slice(0, MAX).map((s) => ({ label: s.tag, detail: String(s.count), type: 'tag', apply: s.tag + ' ' })),
      filter: false,
    };
  };
}

export function slashSource(app: App): CompletionSource {
  return (cx) => {
    const m = cx.matchBefore(/(?:^|\s)\/[\w-]*$/);
    if (!m) return null;
    const slashAt = m.from + m.text.indexOf('/');
    const q = m.text.slice(m.text.indexOf('/') + 1);
    const cmds = app.commands.available();
    const scored = cmds
      .map((c) => ({ c, fm: q ? fuzzyMatch(q, c.name) : { score: 0, ranges: [] } }))
      .filter((x) => x.fm)
      .sort((a, b) => b.fm!.score - a.fm!.score)
      .slice(0, MAX);
    return {
      from: slashAt,
      options: scored.map(({ c }) => {
        return {
          label: '/' + c.name,
          displayLabel: c.name,
          detail: app.commands.keyLabel(c.id),
          type: 'command',
          apply: (view: EditorView, _c: Completion, from: number, to: number) => {
            view.dispatch({ changes: { from, to }, selection: { anchor: from } });
            app.commands.execute(c.id);
          },
        };
      }),
      filter: false,
    };
  };
}

export function calloutSource(): CompletionSource {
  return (cx) => {
    const m = cx.matchBefore(/^\s*(?:>\s*)+\[![\w-]*$/);
    if (!m) return null;
    const from = m.from + m.text.lastIndexOf('[!') + 2;
    return {
      from,
      options: CALLOUT_TYPE_NAMES.map((t) => ({ label: t, type: 'callout', apply: (view: EditorView, _c: Completion, f: number, to: number) => {
        const close = view.state.sliceDoc(to, to + 1) === ']' ? to + 1 : to;
        view.dispatch({ changes: { from: f, to: close, insert: `${t}] ` }, selection: { anchor: f + t.length + 2 } });
      } })),
      validFor: /^[\w-]*$/,
    };
  };
}

export function editorCompletionSources(app: App): CompletionSource[] {
  return [linkSource(app), tagSource(app), slashSource(app), calloutSource()];
}

