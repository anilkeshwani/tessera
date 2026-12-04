// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import type { App } from '@/core/app';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache } from '@/core/metadata';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { DocRegistry } from '@/editor/doc/registry';
import { setOpenDocs } from '@/editor/doc/openDocs';
import { embedEditability } from '@/editor/embed/host';
import { EmbedSession } from '@/editor/embed/session';
import { liveContext } from '@/editor/live/context';
import { renderMarkdown } from '@/editor/render/render';
import { buildHtmlDocument } from '@/features/workflow/importexport/htmlDocument';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  document.body.replaceChildren();
});

async function setup(files: Record<string, string>) {
  const fs = new MemoryFS('folder-embed-test', files);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  await metadata.start();
  const app = {
    fs, vault, settings, metadata,
    workspace: { openLink: vi.fn(async () => null) },
    ui: { notice: vi.fn() },
  } as unknown as App;
  const docs = new DocRegistry(app);
  setOpenDocs(app, docs);
  cleanup.push(async () => {
    await docs.flushAll();
    setOpenDocs(app, null);
    docs.dispose();
    metadata.dispose();
    vault.dispose();
    await settings.flush();
  });
  const state = (path = 'Host.md', embedChain?: string[]) => EditorState.create({
    extensions: [liveContext.of({ app, path: () => path, resolve: (p) => metadata.resolve(p, path), properties: () => 'hidden', showInlineTitle: () => false, embedChain })],
  });
  return { app, docs, state };
}

describe('folder embeds', () => {
  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text', 'vbscript:msgbox(1)', 'https:example.test', 'Space & percent%'])('exports %s children as encoded relative URLs', async (folder) => {
    const child = `${folder}/1`;
    const nested = `${folder}/Child folder/`;
    const text = `![[${folder}/]]`;
    const { app } = await setup({ [child]: '', [`${nested}Plan.md`]: '', 'Host.md': text });
    const host = document.createElement('div');
    const render = renderMarkdown(app, text, 'Host.md', host, { sync: true, static: true });
    cleanup.push(() => render.dispose());
    await render.done;
    const html = buildHtmlDocument({ title: 'Folder export', bodyHtml: host.innerHTML, variables: {} });
    const exported = new DOMParser().parseFromString(html, 'text/html');
    const links = [...exported.querySelectorAll<HTMLAnchorElement>('.md-folder-children a')];
    expect(links).toHaveLength(2);
    for (const [link, path] of links.map((link, i) => [link, [child, nested][i]] as const)) {
      const href = link.getAttribute('href')!;
      expect(link.dataset.href).toBe(path);
      expect(href).toBe('./' + path.split('/').map(encodeURIComponent).join('/'));
      for (const base of ['https://export.test/Host.html', 'file:///export/Host.html']) {
        expect(new URL(href, base).protocol).toBe(new URL(base).protocol);
      }
    }
  });

  it.each(['folder', 'index'] as const)('edits the attached note using the %s naming convention', async (convention) => {
    const path = `Projects/${convention === 'folder' ? 'Projects' : 'index'}.md`;
    const { app, docs, state } = await setup({ [path]: 'Overview.\n', 'Host.md': '![[Projects/]]' });
    app.settings.set('files', 'folderNoteName', convention);
    const read = vi.spyOn(app.vault, 'read');
    const editable = embedEditability(state(), 'Projects/');
    expect(editable).toEqual({ editable: true, path });
    expect(read).not.toHaveBeenCalled();
    if (!editable.editable) throw new Error('Folder note is not editable');
    const session = new EmbedSession({
      app, docs, path: editable.path, subpath: '', depth: 1, chain: ['Host.md'],
      openSource: () => {}, onExit: () => {}, onResize: () => {}, setNestedEditor: () => {},
    });
    cleanup.push(() => session.destroy());
    expect(await session.ready).toBe(true);
    session.view!.dispatch({ changes: { from: 0, insert: 'Edited ' } });
    await docs.flushAll();
    expect(await app.vault.read(path)).toBe('Edited Overview.\n');
    expect(await app.vault.read('Host.md')).toBe('![[Projects/]]');
    expect(read).not.toHaveBeenCalledWith('Projects');
  });

  it('checks folder-note cycles and refuses directories without an enabled note', async () => {
    const { app, state } = await setup({ 'Projects/Projects.md': 'Overview.\n', 'Archive/Plan.md': '' });
    expect(embedEditability(state('Projects/Projects.md'), 'Projects/')).toMatchObject({ editable: false, reason: expect.stringContaining('contains the embed') });
    expect(embedEditability(state('Host.md', ['Projects/Projects.md']), 'Projects/')).toMatchObject({ editable: false, reason: expect.stringContaining('contains the embed') });
    expect(embedEditability(state(), 'Archive/')).toEqual({ editable: false });
    app.settings.set('files', 'folderNotes', false);
    expect(embedEditability(state(), 'Projects/')).toEqual({ editable: false });
  });
});
