import type { App, Feature } from '@/core/app';
import { basename, isMarkdown, stem } from '@/core/path';
import type { RenderHandle } from '@/editor/render/types';
import { downloadBlob, reportError } from '../shared/vaultUtils';
import { convertLinks, type ConvertDirection } from './convertLinks';
import { buildHtmlDocument, codeSyntaxStyles } from './htmlDocument';
import { planImport } from './importPlan';
import { addHeadingAnchors, buildToc, isLocalBlobSrc, MAX_INLINE_IMAGE_BYTES, toPlainText, toRichClipboardHtml } from './richCopy';
import { zipStore, type ZipFile } from './zip';

type RenderFn = (app: App, text: string, sourcePath: string, container: HTMLElement, opts?: { sync?: boolean; static?: boolean }) => RenderHandle;

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Opens a native file chooser for a folder and resolves with the picked files (empty on cancel). */
function pickFolder(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('webkitdirectory', '');
    input.style.display = 'none';
    let settled = false;
    const done = (files: File[]) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done([...(input.files ?? [])]));
    input.addEventListener('cancel', () => done([]));
    document.body.append(input);
    input.click();
  });
}

async function importMarkdownFolder(app: App): Promise<void> {
  const files = await pickFolder();
  if (!files.length) return;
  const destination = await app.ui.prompt({ title: 'Import into folder', value: '', placeholder: 'Vault folder, or empty for the vault root', confirmLabel: 'Choose' });
  if (destination === null) return;
  const items = files.map((file) => ({ file, relativePath: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name }));
  const { planned, skipped } = planImport(items, destination.trim(), (p) => !!app.vault.findCaseInsensitive(p));
  if (!planned.length) {
    app.ui.notice('Nothing to import. Hidden files and folders are skipped.');
    return;
  }
  const notes = planned.filter((p) => isMarkdown(p.target)).length;
  const ok = await app.ui.confirm({
    title: `Import ${plural(planned.length, 'file')}?`,
    message: `${plural(notes, 'note')} and ${plural(planned.length - notes, 'attachment')} are copied with their folders${skipped ? `. ${plural(skipped, 'hidden file')} skipped` : ''}. Names that exist get a number.`,
    confirmLabel: 'Import',
  });
  if (!ok) return;
  let done = 0;
  let failed = 0;
  for (const p of planned) {
    try {
      await app.vault.create(p.target, new Uint8Array(await p.item.file.arrayBuffer()));
      done++;
    } catch (err) {
      failed++;
      console.warn('import failed', p.target, err);
    }
    if (done % 25 === 0) await tick();
  }
  app.ui.notice(`Imported ${plural(done, 'file')}${failed ? `, ${failed} failed` : ''}.`, { kind: failed ? 'error' : 'info' });
}

async function convertScope(app: App, direction: ConvertDirection, scope: 'file' | 'vault'): Promise<void> {
  const toWiki = direction === 'md-to-wiki';
  const label = toWiki ? 'wikilinks' : 'Markdown links';
  const active = app.workspace.activeFile();
  if (scope === 'file' && (!active || !isMarkdown(active))) {
    app.ui.notice('Open a note to convert its links.', { kind: 'error' });
    return;
  }
  try {
    const targets = scope === 'file' ? [active!] : app.vault.markdownFiles().map((f) => f.path);
    const ed = app.workspace.activeEditor();
    const changes: { path: string; before: string; text: string; count: number }[] = [];
    for (let i = 0; i < targets.length; i++) {
      const path = targets[i];
      const text = ed && ed.path === path ? ed.getValue() : await app.vault.read(path);
      const r = convertLinks(text, { direction, resolve: (lp) => app.metadata.resolve(lp, path) });
      if (r.count) changes.push({ path, before: text, text: r.text, count: r.count });
      if (i % 100 === 99) await tick();
    }
    const total = changes.reduce((n, c) => n + c.count, 0);
    if (!total) {
      app.ui.notice(`No links to convert to ${label}.`);
      return;
    }
    const ok = await app.ui.confirm({
      title: `Convert to ${label}?`,
      message: `${plural(total, 'link')} in ${plural(changes.length, 'note')} will change. This rewrites the files.`,
      confirmLabel: 'Convert',
    });
    if (!ok) return;
    for (const c of changes) {
      if (ed && ed.path === c.path) ed.setValue(c.text);
      // The confirm dialog gives the note time to change, so the conversion runs on what is there now.
      else await app.vault.process(c.path, (cur) => (cur === c.before ? c.text : convertLinks(cur, { direction, resolve: (lp) => app.metadata.resolve(lp, c.path) }).text));
    }
    app.ui.notice(`Converted ${plural(total, 'link')} in ${plural(changes.length, 'note')}.`);
  } catch (err) {
    reportError(app, 'Could not convert links', err);
  }
}

function convertPicker(app: App): void {
  const options: { label: string; direction: ConvertDirection; scope: 'file' | 'vault' }[] = [
    { label: 'Current note: Markdown links to wikilinks', direction: 'md-to-wiki', scope: 'file' },
    { label: 'Current note: wikilinks to Markdown links', direction: 'wiki-to-md', scope: 'file' },
    { label: 'Whole vault: Markdown links to wikilinks', direction: 'md-to-wiki', scope: 'vault' },
    { label: 'Whole vault: wikilinks to Markdown links', direction: 'wiki-to-md', scope: 'vault' },
  ];
  app.ui.suggest({
    placeholder: 'Convert links',
    items: (q) => options.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase())),
    render: (o) => <div class="sg-row"><span class="sg-row-text"><span class="sg-row-title">{o.label}</span></span></div>,
    onChoose: (o) => void convertScope(app, o.direction, o.scope),
  });
}

async function exportVaultZip(app: App): Promise<void> {
  try {
    const files = app.vault.files();
    if (!files.length) {
      app.ui.notice('The vault has no files to export.');
      return;
    }
    app.ui.notice(`Collecting ${plural(files.length, 'file')}...`, { timeout: 2000 });
    const entries: ZipFile[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      entries.push({ name: f.path, data: await app.vault.readBinary(f.path), mtime: new Date(f.stat.mtime) });
      if (i % 50 === 49) await tick();
    }
    downloadBlob(`${app.vault.name || 'vault'}.zip`, zipStore(entries) as BlobPart, 'application/zip');
    app.ui.notice(`Exported ${plural(entries.length, 'file')}.`);
  } catch (err) {
    reportError(app, 'Could not export the vault', err);
  }
}

function themeVariables(): Record<string, string> {
  const names = new Set<string>();
  for (const sheet of [...document.styleSheets]) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of [...rules]) {
      if (!(rule instanceof CSSStyleRule) || !/(^|[\s,])(:root|body|html|\.theme-(light|dark))\b/.test(rule.selectorText)) continue;
      for (const n of [...rule.style]) if (n.startsWith('--')) names.add(n);
    }
  }
  for (const el of [document.documentElement, document.body]) for (const n of [...el.style]) if (n.startsWith('--')) names.add(n);
  const cs = getComputedStyle(document.body);
  const out: Record<string, string> = {};
  for (const n of names) out[n] = cs.getPropertyValue(n).trim();
  return out;
}

async function inlineImages(container: HTMLElement): Promise<void> {
  for (const img of [...container.querySelectorAll('img')]) {
    const src = img.getAttribute('src') ?? '';
    // Only vault files (blob: URLs) are read; remote images are never fetched.
    if (!isLocalBlobSrc(src)) continue;
    try {
      const blob = await (await fetch(src)).blob();
      if (blob.size > MAX_INLINE_IMAGE_BYTES) continue;
      img.setAttribute('src', await new Promise<string>((res, rej) => {
        const r = new FileReader();
        r.onload = () => res(String(r.result));
        r.onerror = () => rej(r.error);
        r.readAsDataURL(blob);
      }));
    } catch {
      // An image that cannot be read keeps its original address.
    }
  }
}

async function exportNoteHtml(app: App, toc = false): Promise<void> {
  const path = app.workspace.activeFile();
  if (!path || !isMarkdown(path)) {
    app.ui.notice('Open a note to export it as HTML.', { kind: 'error' });
    return;
  }
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:800px;visibility:hidden';
  document.body.append(host);
  let handle: RenderHandle | null = null;
  try {
    const mod = (await import('@/editor/index')) as { renderMarkdown?: RenderFn };
    if (!mod.renderMarkdown) throw new Error('The Markdown renderer is not available yet');
    const ed = app.workspace.activeEditor();
    const text = ed && ed.path === path ? ed.getValue() : await app.vault.read(path);
    handle = mod.renderMarkdown(app, text, path, host, { sync: true, static: true });
    await handle.done;
    await inlineImages(host);
    const headings = addHeadingAnchors(host);
    const html = buildHtmlDocument({
      title: stem(path),
      bodyHtml: (toc ? buildToc(headings) : '') + host.innerHTML,
      variables: themeVariables(),
      syntaxCss: codeSyntaxStyles(document),
      dark: document.body.classList.contains('theme-dark') || document.documentElement.classList.contains('theme-dark'),
    });
    downloadBlob(`${stem(basename(path))}.html`, html, 'text/html');
    app.ui.notice(`Exported "${stem(path)}" as HTML.`);
  } catch (err) {
    reportError(app, 'Could not export the note', err);
  } finally {
    handle?.dispose();
    host.remove();
  }
}

async function copyRich(app: App, source: boolean): Promise<void> {
  const path = app.workspace.activeFile();
  const ed = app.workspace.activeEditor();
  if (!path || !isMarkdown(path)) {
    app.ui.notice('Open a note to copy it.', { kind: 'error' });
    return;
  }
  const selected = ed && ed.path === path ? ed.getSelection() : '';
  const text = selected || (ed && ed.path === path ? ed.getValue() : await app.vault.read(path));
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;width:800px;visibility:hidden';
  document.body.append(host);
  let handle: RenderHandle | null = null;
  try {
    const mod = (await import('@/editor/index')) as { renderMarkdown?: RenderFn };
    if (!mod.renderMarkdown) throw new Error('The Markdown renderer is not available yet');
    handle = mod.renderMarkdown(app, text, path, host, { sync: true, static: true });
    await handle.done;
    await inlineImages(host);
    addHeadingAnchors(host);
    const html = toRichClipboardHtml(host, { wikilinks: 'text' });
    // HTML source goes out as text only, so rich targets paste the markup itself.
    await navigator.clipboard.write([new ClipboardItem(source
      ? { 'text/plain': new Blob([html], { type: 'text/plain' }) }
      : {
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([toPlainText(host)], { type: 'text/plain' }),
        })]);
    app.ui.notice(source ? 'Copied as HTML source.' : 'Copied as rich text.');
  } catch (err) {
    reportError(app, 'Could not copy the note', err);
  } finally {
    handle?.dispose();
    host.remove();
  }
}

export const importExportFeature: Feature = {
  id: 'import-export',
  name: 'Import and export',
  description: 'Imports a folder of Markdown files, converts link styles, and exports the vault as a ZIP or a note as HTML.',
  defaultOn: true,
  setup(app) {
    const cmd = (id: string, name: string, icon: string, run: () => void | Promise<void>, needsNote = false) =>
      app.commands.register({
        id,
        name,
        icon,
        ...(needsNote
          ? { check: (c: boolean) => { const f = app.workspace.activeFile(); if (!f || !isMarkdown(f)) return false; if (!c) void run(); return true; } }
          : { run }),
      });
    const offs = [
      cmd('import:markdown-folder', 'Importer: Import a folder of Markdown files', 'folder-input', () => importMarkdownFolder(app)),
      cmd('import:convert-links', 'Importer: Convert links between Markdown and wikilink styles', 'replace', () => convertPicker(app)),
      cmd('import:convert-links-to-wikilinks', 'Importer: Convert Markdown links to wikilinks in this note', 'replace', () => convertScope(app, 'md-to-wiki', 'file'), true),
      cmd('import:convert-links-to-markdown', 'Importer: Convert wikilinks to Markdown links in this note', 'replace', () => convertScope(app, 'wiki-to-md', 'file'), true),
      cmd('import:convert-vault-links-to-wikilinks', 'Importer: Convert Markdown links to wikilinks in the whole vault', 'replace', () => convertScope(app, 'md-to-wiki', 'vault')),
      cmd('import:convert-vault-links-to-markdown', 'Importer: Convert wikilinks to Markdown links in the whole vault', 'replace', () => convertScope(app, 'wiki-to-md', 'vault')),
      cmd('export:vault-zip', 'Export: Download the vault as a ZIP file', 'archive', () => exportVaultZip(app)),
      cmd('export:note-html', 'Export: Download this note as HTML', 'file-code', () => exportNoteHtml(app), true),
      cmd('export:note-html-toc', 'Export: Download this note as HTML with contents', 'file-code', () => exportNoteHtml(app, true), true),
      cmd('export:copy-rich-text', 'Copy as rich text', 'clipboard-copy', () => copyRich(app, false), true),
      cmd('export:copy-html-source', 'Copy as HTML source', 'code', () => copyRich(app, true), true),
    ];
    return () => offs.forEach((o) => o());
  },
};

