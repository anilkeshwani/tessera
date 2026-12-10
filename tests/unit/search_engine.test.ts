import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryFS } from '@/core/fs/memory';
import { createMetadataCache, metadataIdle } from '@/core/metadata';
import type { MetadataCache } from '@/core/metadata/types';
import { SearchCore } from '@/core/search/core';
import { createSearchEngine } from '@/core/search';
import type { SearchEngine } from '@/core/search/types';
import { SettingsStore } from '@/core/settings';
import { Vault } from '@/core/vault';
import { readFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { join } from 'node:path';
import { diagramSearchText } from '@/core/search/diagramText';
import { budgetMs } from '../timingBudget';

const FILES: Record<string, string> = {
  'Recipes/Bread.md': '---\ntags: [food/baking]\nstatus: Draft\nduration: 3\n---\n# Bread\nMix flour and water.\nKnead the dough.\n\n## Baking\nBake at 220 degrees. #oven\n- [ ] buy flour\n- [x] call baker\n- [?] maybe email',
  'Recipes/Cake.md': '---\nstatus: Published\nduration: 8\nempty:\n---\nFlour, sugar and eggs.\nMix well. Then bake.\n\n> [!tip]\n> Water is not needed.',
  'Journal/2022-07-01.md': 'Called the plumber about water.\nmix of things. Flour shop closed #work/meetings',
  'Journal/Other.md': '```\nflour inside code\n```\nnothing #myjob/work',
  'Attachments/flour.png': 'binary',
  'Private/secret.md': 'flour secret',
};

const open: { metadata: MetadataCache; engine: SearchEngine }[] = [];
afterEach(() => {
  for (const o of open.splice(0)) {
    o.metadata.dispose();
    (o.engine as unknown as { dispose(): void }).dispose();
  }
});

async function setup(files = FILES) {
  const fs = new MemoryFS('search', files);
  const vault = new Vault(fs);
  await vault.load();
  const settings = new SettingsStore(fs);
  settings.set('files', 'excluded', ['Private/']);
  const metadata = createMetadataCache(vault, settings);
  const engine = createSearchEngine(vault, metadata, settings);
  open.push({ metadata, engine });
  await metadata.start();
  return { fs, vault, settings, metadata, engine };
}

async function paths(engine: SearchEngine, q: string) {
  return (await engine.search(q, { sort: 'name-asc' })).map((r) => r.path);
}

describe('search engine', () => {
  it('matches words in content or file name, ignoring case', async () => {
    const { engine } = await setup();
    expect(await paths(engine, 'FLOUR')).toEqual(['Recipes/Bread.md', 'Recipes/Cake.md', 'Attachments/flour.png', 'Journal/2022-07-01.md', 'Journal/Other.md'].sort((a, b) => a.split('/')[1].localeCompare(b.split('/')[1])));
    expect(await paths(engine, 'flour water')).toEqual(['Journal/2022-07-01.md', 'Recipes/Bread.md', 'Recipes/Cake.md']);
    expect(await paths(engine, 'secret')).toEqual([]);
  });

  it('supports OR, negation, groups, phrases and regex', async () => {
    const { engine } = await setup();
    expect(await paths(engine, 'plumber OR sugar')).toEqual(['Journal/2022-07-01.md', 'Recipes/Cake.md']);
    expect(await paths(engine, 'flour -water')).toEqual(['Attachments/flour.png', 'Journal/Other.md']);
    expect(await paths(engine, 'flour -(water OR code)')).toEqual(['Attachments/flour.png']);
    expect(await paths(engine, '"knead the dough"')).toEqual(['Recipes/Bread.md']);
    expect(await paths(engine, '/\\d{3} degrees/')).toEqual(['Recipes/Bread.md']);
  });

  it('returns line context for matches', async () => {
    const { engine } = await setup();
    const [r] = await engine.search('knead');
    expect(r.matches).toEqual([{ line: 7, start: 0, end: 5, text: 'Knead the dough.', offset: FILES['Recipes/Bread.md'].indexOf('Knead'), ranges: [[0, 5]] }]);
    expect(r.nameMatch).toBe(false);
    const [n] = await engine.search('file:cake');
    expect(n.nameMatch).toBe(true);
  });

  it('handles file:, path: and content:', async () => {
    const { engine } = await setup();
    expect(await paths(engine, 'file:.png')).toEqual(['Attachments/flour.png']);
    expect(await paths(engine, 'path:"Journal/2022"')).toEqual(['Journal/2022-07-01.md']);
    expect(await paths(engine, 'path:/\\d{4}-\\d{2}/')).toEqual(['Journal/2022-07-01.md']);
    expect(await paths(engine, 'content:flour')).not.toContain('Attachments/flour.png');
  });

  it('handles tag: with nesting', async () => {
    const { engine } = await setup();
    expect(await paths(engine, 'tag:food')).toEqual(['Recipes/Bread.md']);
    expect(await paths(engine, 'tag:#work')).toEqual(['Journal/2022-07-01.md']);
    expect(await paths(engine, 'tag:work/meetings OR tag:oven')).toEqual(['Journal/2022-07-01.md', 'Recipes/Bread.md']);
  });

  it('handles line:, block:, section: and task operators', async () => {
    const { engine } = await setup();
    expect(await paths(engine, 'line:(mix flour)')).toEqual(['Journal/2022-07-01.md', 'Recipes/Bread.md']);
    expect(await paths(engine, 'mix flour -line:(mix flour)')).toEqual(['Recipes/Cake.md']);
    expect(await paths(engine, 'block:(mix bake)')).toEqual(['Recipes/Cake.md']);
    expect(await paths(engine, 'section:(bake flour)')).toEqual(['Recipes/Bread.md', 'Recipes/Cake.md']);
    expect(await paths(engine, 'section:(knead bake)')).toEqual([]);
    expect(await paths(engine, 'task:(call OR email)')).toEqual(['Recipes/Bread.md']);
    expect(await paths(engine, 'task-todo:call')).toEqual([]);
    expect(await paths(engine, 'task-todo:flour')).toEqual(['Recipes/Bread.md']);
    expect(await paths(engine, 'task-done:email')).toEqual(['Recipes/Bread.md']);
    const [r] = await engine.search('task:call');
    expect(r.matches.map((m) => m.text)).toEqual(['- [x] call baker']);
  });

  it('handles match-case:, ignore-case: and the matchCase option', async () => {
    const { engine } = await setup();
    expect(await paths(engine, 'match-case:Flour')).toEqual(['Journal/2022-07-01.md', 'Recipes/Cake.md']);
    expect((await engine.search('Flour', { matchCase: true })).length).toBe(2);
    expect((await engine.search('ignore-case:Flour', { matchCase: true })).length).toBe(5);
  });

  it('handles properties', async () => {
    const { engine } = await setup();
    expect(await paths(engine, '[status]')).toEqual(['Recipes/Bread.md', 'Recipes/Cake.md']);
    expect(await paths(engine, '[status:draft]')).toEqual(['Recipes/Bread.md']);
    expect(await paths(engine, '[status:Draft OR Published]')).toEqual(['Recipes/Bread.md', 'Recipes/Cake.md']);
    expect(await paths(engine, '[duration:>5]')).toEqual(['Recipes/Cake.md']);
    expect(await paths(engine, '[empty:null]')).toEqual(['Recipes/Cake.md']);
    expect(await paths(engine, '[tags:baking]')).toEqual(['Recipes/Bread.md']);
  });

  it('follows vault changes', async () => {
    const { engine, vault, metadata } = await setup();
    await vault.create('New.md', 'zebra crossing');
    await vault.modify('Recipes/Cake.md', 'no more zebra');
    await vault.rename('Journal/Other.md', 'Journal/Renamed.md');
    await vault.delete('Recipes/Bread.md', 'permanent');
    await metadataIdle(metadata);
    expect(await paths(engine, 'zebra')).toEqual(['Recipes/Cake.md', 'New.md'].sort((a, b) => a.split('/').pop()!.localeCompare(b.split('/').pop()!)));
    expect(await paths(engine, 'file:renamed')).toEqual(['Journal/Renamed.md']);
    expect(await paths(engine, 'knead')).toEqual([]);
  });

  it('supersedes older queries', async () => {
    const { engine } = await setup();
    const first = engine.search('flour');
    const second = engine.search('water');
    expect(await first).toEqual([]);
    expect((await second).length).toBe(3);
  });

  it('sorts by name and modification time', async () => {
    const { engine } = await setup({ 'b.md': 'x', 'a.md': 'x', 'c/z.md': 'x' });
    expect((await engine.search('x', { sort: 'name-desc' })).map((r) => r.path)).toEqual(['c/z.md', 'b.md', 'a.md']);
    expect((await engine.search('x', { limit: 1 })).length).toBe(1);
  });

  it('reads only what the metadata cache did not deliver', async () => {
    const fs = new MemoryFS('share', { 'a.md': 'alpha', 'b.canvas': '{"nodes":[{"text":"alpha"}]}' });
    const vault = new Vault(fs);
    await vault.load();
    const settings = new SettingsStore(fs);
    const metadata = createMetadataCache(vault, settings);
    const engine = createSearchEngine(vault, metadata, settings);
    open.push({ metadata, engine });
    const spy = vi.spyOn(fs, 'readTextMany');
    await metadata.start();
    expect((await engine.search('alpha')).map((r) => r.path).sort()).toEqual(['a.md', 'b.canvas']);
    expect(spy.mock.calls.flatMap((c) => c[0]).sort()).toEqual(['a.md', 'b.canvas']);
  });
});

describe('diagram search text', () => {
  const plain = readFileSync(join(process.cwd(), 'tests/fixtures/diagrams/roundtrip.drawio'), 'utf8');
  // The first page in draw.io's compressed form: deflate-raw of the URI-encoded model, in base64.
  const roundtrip = plain.replace(/(<diagram id="rt-1" name="Services">)\s*(<mxGraphModel[\s\S]*?<\/mxGraphModel>)\s*/, (_m, open: string, model: string) =>
    open + Buffer.from(deflateRawSync(Buffer.from(encodeURIComponent(model)))).toString('base64'));

  it('lists page names and plain shape labels, including compressed pages, and no markup', () => {
    const text = diagramSearchText(roundtrip)!;
    const lines = text.split('\n');
    expect(lines).toContain('Services');
    expect(lines).toContain('Second page');
    expect(lines).toContain('API & gateway');
    expect(roundtrip).not.toContain('Worker &lt;b&gt;A');
    expect(lines).toContain('Worker A');
    expect(text).not.toMatch(/mxCell|style=|<b>|fillColor/);
    // Layer names are structure, not content.
    expect(lines).not.toContain('Notes');
  });

  it('gives no text for a file the reader rejects', () => {
    expect(diagramSearchText('<mxfile><diagram>')).toBeNull();
  });

  it('finds a diagram by a shape label and not by its XML', async () => {
    const { engine, vault, metadata } = await setup({ 'Plan.md': 'nothing here', 'Map.drawio': roundtrip });
    expect((await engine.search('gateway')).map((r) => r.path)).toEqual(['Map.drawio']);
    expect(await engine.search('fillColor')).toEqual([]);
    // After an edit and the metadata reindex, search still holds labels and never the XML.
    await vault.modify('Map.drawio', roundtrip.replace('Second page', 'Harbor page'));
    await metadataIdle(metadata);
    await expect.poll(async () => (await engine.search('harbor')).map((r) => r.path)).toEqual(['Map.drawio']);
    expect(await engine.search('fillColor')).toEqual([]);
    expect(await engine.search('mxGraphModel')).toEqual([]);
  });
});

describe('search core performance', () => {
  it('answers a two-word query over 10,000 notes quickly', () => {
    const core = new SearchCore();
    const words = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore magna aliqua'.split(' ');
    let k = 1;
    const items = [];
    for (let n = 0; n < 10000; n++) {
      let s = `# Note ${n}\n`;
      while (s.length < 3000) {
        for (let w = 0; w < 12; w++) s += words[(k = (k * 48271) % 2147483647) % words.length] + ' ';
        s += '\n';
      }
      if (n % 100 === 0) s += 'needle haystack\n';
      items.push({ path: `f${n % 30}/Note ${n}.md`, mtime: n, ctime: n, text: s });
    }
    core.set(items);
    core.run('needle haystack');
    const t0 = performance.now();
    const res = core.run('needle haystack');
    const ms = performance.now() - t0;
    console.log(`search: two-word query over 10,000 notes in ${ms.toFixed(1)} ms`);
    expect(res.length).toBe(100);
    const t1 = performance.now();
    core.run('lorem magna');
    console.log(`search: common two-word query in ${(performance.now() - t1).toFixed(1)} ms`);
    expect(ms).toBeLessThan(budgetMs(600));
  });
});
