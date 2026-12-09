import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '@/core/app';
import { renameFile, renameFileWithResult } from '@/core/fileRename';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import { parseDiagram, parseDiagramLink } from '@/core/metadata/diagramLinks';
import type { ParseRequest, ParseResponse } from '@/core/metadata/indexer.worker';
import { unpack } from '@/core/metadata/packed';
import { DIAGRAM_MARKER } from '@/core/metadata/sourceFormat';
import type { MetadataCache } from '@/core/metadata/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { FollowEdits } from '@/features/attachments/followEdits';
import { DEFAULT_LIMITS, readDiagram } from '@/features/diagrams/model/reader';

const fixture = readFileSync(new URL('../fixtures/diagrams/shape_links.drawio', import.meta.url), 'utf8');
const diagramPath = 'Diagrams/Board.DRAWIO.XML';
const note = 'Notes/Research & Design.md';
const renamed = "Notes/Plan & Review's.md";
const open: MetadataCache[] = [];

afterEach(() => {
  for (const metadata of open.splice(0)) metadata.dispose();
  vi.unstubAllGlobals();
});

async function setup(files: Record<string, string> = {}) {
  const fs = new MemoryFS('diagram-links', { [note]: '', [diagramPath]: fixture, ...files });
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  const metadata = createMetadataCache(vault, settings);
  open.push(metadata);
  await metadata.start();
  const ui = { confirm: async () => true, notice: vi.fn() } as unknown as App['ui'];
  return { fs, vault, metadata, settings, ui };
}

function compressedPayload(text: string) {
  const doc = readDiagram(text);
  if ('error' in doc) throw new Error(doc.message);
  const { payloadStart, payloadEnd } = doc.pages[1];
  const raw = text.slice(payloadStart, payloadEnd);
  const xml = decodeURIComponent(inflateRawSync(Buffer.from(raw, 'base64')).toString());
  return { raw, xml, start: payloadStart, end: payloadEnd };
}

describe('diagram links in metadata', () => {
  it('serves shape locations from the worker and keeps them when the pack is cloned', async () => {
    const messages: ParseResponse[] = [];
    const worker = {
      onmessage: (_ev: { data: ParseRequest }) => {},
      postMessage: (msg: ParseResponse) => messages.push(structuredClone(msg)),
    };
    vi.stubGlobal('self', worker);
    await import('@/core/metadata/indexer.worker');
    worker.onmessage({ data: { id: 7, texts: [DIAGRAM_MARKER + fixture, DIAGRAM_MARKER + '<broken>', '[[Plain note]]'] } });
    const response = messages[0];
    expect(response.id).toBe(7);
    if (!('packed' in response)) throw new Error('Expected packed metadata.');
    const [packed, broken, plain] = response.packed;
    const cache = unpack(packed);
    expect(cache.embeds).toEqual([]);
    expect(cache.links.map(({ path, subpath, display, diagram }) => [path, subpath, display, diagram])).toEqual([
      ['Research & Design', '#Summary', 'Read & review', { pageId: 'inline', pageIndex: 0, pageName: 'Overview', cellId: 'first', label: 'Same label' }],
      ['../Notes/Research & Design.md', '', undefined, { pageId: 'inline', pageIndex: 0, pageName: 'Overview', cellId: 'bare', label: 'Hidden layer' }],
      ['Research & Design', '', undefined, { pageId: 'inline', pageIndex: 0, pageName: 'Overview', cellId: 'edge-label', label: 'Caption' }],
      ['Missing', '', undefined, { pageId: 'inline', pageIndex: 0, pageName: 'Overview', cellId: 'missing', label: '' }],
      ['Research & Design', '', 'Detailed view', { pageId: 'detail', pageIndex: 1, pageName: 'Details & review', cellId: 'second', label: 'Same label' }],
    ]);
    for (const ref of cache.links) expect(ref).toMatchObject({ embed: false, pos: { start: 0, end: 0, line: 0 } });
    expect(unpack(broken)).toMatchObject({ diagramIncomplete: true, links: [] });
    expect(unpack(plain).links[0].diagram).toBeUndefined();
  });

  it('uses the page index when there is no page ID and caps label length', () => {
    const body = '<mxGraphModel><root><object id="a" link="[[Target]]" label="' + 'x'.repeat(81) + '"><mxCell/></object></root></mxGraphModel>';
    expect(parseDiagram(body).links[0].diagram).toEqual({ pageId: undefined, pageIndex: 0, pageName: 'Page-1', cellId: 'a', label: 'x'.repeat(80) });
  });

  it.each([
    'mailto:a@example.test', 'tessera://vault/Note', 'obsidian://open?file=Note', 'data:page/id,p1',
    '//example.test/path', '/absolute.md', 'folder/', '[[A]] [[B]]', 'See [[A]]', '![[A]]', ' [[A]]', '[[https://example.test]]',
  ])('ignores link attributes of the form %s', (value) => {
    expect(parseDiagramLink(value)).toBeUndefined();
  });

  it('resolves links by diagram source and reindexes edits and extension changes', async () => {
    const { vault, metadata } = await setup({
      'Board.drawio.svg': fixture, 'Board.drawio.png': fixture, 'Incoming.txt': fixture, 'Alt.md': '',
      'Board.dIo': fixture, 'Folder/note.md': '',
    });
    expect(metadata.resolvedLinks.get(diagramPath)?.get(note)).toBe(4);
    expect(metadata.unresolvedLinks.get(diagramPath)).toEqual(new Map([['Missing', 1]]));
    expect(metadata.backlinks(note).find((bl) => bl.source === diagramPath)?.refs.map((r) => r.diagram?.cellId)).toEqual(['first', 'bare', 'edge-label', 'second']);
    expect(metadata.backlinksToUnresolved('Missing').map((bl) => bl.source).sort()).toEqual(['Board.dIo', diagramPath]);
    expect(metadata.getCache('Board.drawio.svg')).toBeUndefined();
    expect(metadata.getCache('Board.drawio.png')).toBeUndefined();
    await vault.rename('Incoming.txt', 'Incoming.dRaWiO');
    const edited = fixture.replace('[[Missing]]', '[[Alt]]').replace('[[Research &amp; Design]]"><mxCell parent="edge"', 'Folder"><mxCell parent="edge"');
    await vault.modify(diagramPath, edited);
    await metadataIdle(metadata);
    expect(metadata.resolvedLinks.get('Incoming.dRaWiO')?.get(note)).toBe(4);
    expect(metadata.resolvedLinks.get(diagramPath)?.get('Alt.md')).toBe(1);
    expect(metadata.unresolvedLinks.get(diagramPath)).toEqual(new Map([['Folder', 1]]));
  });
});

describe('diagram links on rename', () => {
  it('flushes a new shape link before collecting diagram sources', async () => {
    const original = '<mxGraphModel><root/></mxGraphModel>';
    const app = await setup({ [diagramPath]: original });
    const events = new EventTarget();
    vi.stubGlobal('window', events);
    events.addEventListener('tessera:flush', (event) => {
      (event as CustomEvent<Promise<unknown>[]>).detail.push(app.vault.modify(diagramPath, fixture));
    });
    expect(await renameFileWithResult(app, note, 'Notes/Updated.md')).toEqual({ changed: 1, skipped: [] });
    expect(await app.vault.read(diagramPath)).toContain('link="../Notes/Updated.md"');
  });

  it('changes only the link value bytes in inline XML and in the decoded compressed page', async () => {
    const original = '\uFEFF' + fixture.replaceAll('\n', '\r\n');
    const app = await setup({ [diagramPath]: original });
    const before = compressedPayload(original);
    expect(await renameFileWithResult(app, note, renamed)).toEqual({ changed: 1, skipped: [] });
    const actual = Buffer.from(await app.vault.readBinary(diagramPath)).toString('utf8');
    const after = compressedPayload(actual);
    expect(after.raw).not.toBe(before.raw);
    expect(Buffer.from(after.xml)).toEqual(Buffer.from(before.xml.replace(
      'link="[[Research &amp; Design|Detailed view]]"', 'link="[[Plan &amp; Review\'s|Detailed view]]"',
    )));
    const expected = original.replace(
      "link='[[Research &amp; Design#Summary|Read &amp; review]]'", "link='[[Plan &amp; Review&apos;s#Summary|Read &amp; review]]'",
    ).replace(
      'link="../Notes/Research &amp; Design.md"', 'link="../Notes/Plan &amp; Review\'s.md"',
    ).replace(
      'link="[[Research &amp; Design]]"', 'link="[[Plan &amp; Review\'s]]"',
    );
    expect(Buffer.from(actual.slice(0, after.start) + before.raw + actual.slice(after.end))).toEqual(Buffer.from(expected));
    await metadataIdle(app.metadata);
    expect(app.metadata.resolvedLinks.get(diagramPath)?.get(renamed)).toBe(4);
  });

  it('retries from the bytes on disk and resolves fresh links against the old file paths', async () => {
    const app = await setup({ 'Other/Research & Design.md': '' });
    const read = app.vault.readBinary.bind(app.vault);
    const concurrent = fixture
      .replace('link="[[Research &amp; Design]]"', 'link="[[Other/Research &amp; Design]]"')
      .replace('[[Missing]]', '[[../Notes/Research &amp; Design#Fresh link]]')
      .replace('host="fixture"', 'host="editor"');
    let reads = 0;
    vi.spyOn(app.vault, 'readBinary').mockImplementation(async (path) => {
      if (path === diagramPath && ++reads === 2) await app.fs.writeText(diagramPath, concurrent);
      return read(path);
    });
    expect(await renameFileWithResult(app, note, 'Notes/Updated.md')).toEqual({ changed: 1, skipped: [] });
    expect(reads).toBe(4);
    const result = await app.vault.read(diagramPath);
    expect(result).toContain('host="editor"');
    expect(result).toContain('link="[[Other/Research &amp; Design]]"');
    expect(result).toContain('link="[[../Notes/Updated#Fresh link]]"');
  });

  it('retries when the caller reads newer text and records the successful rewrite for undo', async () => {
    const app = await setup();
    const edits = new FollowEdits(app);
    const concurrent = fixture.replace('host="fixture"', 'host="editor"');
    let calls = 0;
    const process: Vault['process'] = async (path, transform) => {
      if (++calls === 1) await app.vault.modify(path, concurrent);
      return edits.apply(path, transform);
    };
    expect(await renameFileWithResult(app, note, 'Notes/Updated.md', false, false, process)).toEqual({ changed: 1, skipped: [] });
    expect(calls).toBe(2);
    expect(await app.vault.read(diagramPath)).toContain('host="editor"');
    expect(edits.changedFiles).toBe(1);
    await edits.check();
    await edits.restore();
    expect(await app.vault.read(diagramPath)).toBe(concurrent);
  });

  it('reports diagrams whose links cannot be inspected or rewritten safely', async () => {
    const large = fixture + ' '.repeat(DEFAULT_LIMITS.maxText);
    const ambiguous = fixture.replace('id="untouched"', 'id="inline"');
    const app = await setup({ 'Large.drawio': large, 'Ambiguous.drawio': ambiguous, 'Broken.dio': '<broken>' });
    expect(app.metadata.getCache('Large.drawio')).toMatchObject({ diagramIncomplete: true, links: [] });
    expect(await renameFileWithResult(app, note, 'Notes/Updated.md')).toEqual({
      changed: 1, skipped: ['Ambiguous.drawio', 'Broken.dio', 'Large.drawio'],
    });
    expect(await app.vault.read('Ambiguous.drawio')).toBe(ambiguous);
    expect(await app.vault.read('Large.drawio')).toBe(large);
    expect(await app.vault.read('Broken.dio')).toBe('<broken>');
  });

  it('skips the diagram after three unsuccessful attempts', async () => {
    const app = await setup();
    const read = app.vault.readBinary.bind(app.vault);
    let reads = 0;
    vi.spyOn(app.vault, 'readBinary').mockImplementation(async (path) => {
      if (path === diagramPath && ++reads % 2 === 0) await app.fs.writeText(path, fixture + ' '.repeat(reads));
      return read(path);
    });
    expect(await renameFileWithResult(app, note, 'Notes/Updated.md')).toEqual({ changed: 0, skipped: [diagramPath] });
    expect(reads).toBe(6);
    expect(await app.vault.read(diagramPath)).toBe(fixture + ' '.repeat(reads));
  });

  it('keeps invalid UTF-8 bytes and reports the skipped diagram in the rename notice', async () => {
    const app = await setup();
    const bytes = Buffer.from(fixture);
    bytes[bytes.indexOf('fixture')] = 0xff;
    await app.vault.modify(diagramPath, bytes);
    expect(await renameFile(app, note, 'Notes/Updated.md')).toBe(0);
    expect(app.ui.notice).toHaveBeenCalledWith(`Could not update diagram links in ${diagramPath}.`, { timeout: 10000 });
    expect(Buffer.from(await app.vault.readBinary(diagramPath))).toEqual(bytes);
  });
});
