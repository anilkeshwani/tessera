import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDeclaredFile, ModelDownloads } from '../../electron/readAloud/downloads';
import { DOWNLOADABLE_ENGINES, engineFiles } from '../../electron/readAloud/engineFiles';
import { ENGINE_CATALOG } from '../../src/features/readAloud/engines/catalog';
import { DOWNLOADABLE_CATALOG } from '../../src/features/readAloud/engines/downloadable';

const FORBIDDEN_SUFFIX = /\.(pt|pth|pkl|pickle|ckpt|npy)$/i;

describe('downloadable engine file lists', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'tessera-engine-files-'));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  describe.each(Object.entries(DOWNLOADABLE_ENGINES))('%s', (id, engine) => {
    const files = engineFiles(engine);

    it('declares valid files that come from a pinned Hugging Face revision or a PyPI release', () => {
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) expect(checkDeclaredFile(f), f.name).toBeNull();
      const urls = engine.folders.flatMap((f) => f.files.map(([file]) => {
        if (f.pypi) {
          // PyPI addresses a file by its hash, so the URL pins the content as a revision does.
          expect(f.pypi).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{60}$/);
          return `https://files.pythonhosted.org/packages/${f.pypi}/${file}`;
        }
        expect(f.revision).toMatch(/^[0-9a-f]{40}$/);
        return `https://huggingface.co/${f.repo}/resolve/${f.revision}/${file}`;
      }));
      expect(files.map((f) => f.url)).toEqual(urls);
    });

    it('lists no file that unpickles or loads arbitrary code', () => {
      for (const f of files) expect(f.name, f.name).not.toMatch(FORBIDDEN_SUFFIX);
    });

    it('names every file once and puts each folder under its own name', () => {
      const names = files.map((f) => f.name.toLowerCase());
      expect(new Set(names).size).toBe(names.length);
      const dirs = engine.folders.map((f) => f.dir);
      expect(new Set(dirs).size).toBe(dirs.length);
      for (const f of files) expect(dirs.some((d) => f.name.startsWith(`${d}/`)), f.name).toBe(true);
    });

    it('has a status the downloader accepts, with the summed bytes', async () => {
      const downloads = new ModelDownloads({ root, files: (key) => (key === id ? files : undefined) });
      const status = await downloads.status(id);
      expect(status.complete).toBe(false);
      expect(status.files).toHaveLength(files.length);
      expect(status.totalBytes).toBe(files.reduce((n, f) => n + f.bytes, 0));
    });
  });

  it('honors a test base URL for a folder and defaults to Hugging Face', () => {
    const folder = { dir: 'd', repo: 'o/r', revision: '1'.repeat(40), files: [['a/b.bin', 3, '0'.repeat(64)] as [string, number, string]] };
    const [plain] = engineFiles({ arch: [], runsWith: [], folders: [folder] });
    const [local] = engineFiles({ arch: [], runsWith: [], folders: [{ ...folder, baseUrl: 'http://127.0.0.1:1' }] });
    expect(plain.url).toBe(`https://huggingface.co/o/r/resolve/${'1'.repeat(40)}/a/b.bin`);
    expect(local.url).toBe(`http://127.0.0.1:1/o/r/resolve/${'1'.repeat(40)}/a/b.bin`);
  });
});

describe('downloadable engine catalog', () => {
  it('has one entry for each downloadable engine', () => {
    expect(DOWNLOADABLE_CATALOG.map((i) => i.id).sort()).toEqual(Object.keys(DOWNLOADABLE_ENGINES).sort());
  });

  it('describes each engine as a downloadable one with a license and voices', () => {
    for (const info of DOWNLOADABLE_CATALOG) {
      expect(info.downloadable, info.id).toBe(true);
      expect(info.files, info.id).toEqual([]);
      expect(info.license.id, info.id).toBeTruthy();
      expect(info.voices.length, info.id).toBeGreaterThan(0);
    }
  });

  it('recommends exactly one engine, Phonon', () => {
    expect(DOWNLOADABLE_CATALOG.filter((i) => i.recommended).map((i) => i.id)).toEqual(['phonon']);
  });

  it('shares no id with another engine', () => {
    const ids = ENGINE_CATALOG.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  describe('pocket', () => {
    const info = DOWNLOADABLE_CATALOG.find((i) => i.id === 'pocket')!;
    const names = engineFiles(DOWNLOADABLE_ENGINES.pocket).map((f) => f.name);
    const embedding = (voice: string) => `pocket-tts-without-voice-cloning/languages/english/embeddings/${voice}.safetensors`;

    it('has an embedding file for each voice', () => {
      for (const voice of info.voices) expect(names, voice.id).toContain(embedding(voice.id));
    });

    it('leaves out the voices whose license forbids them', () => {
      for (const voice of ['cosette', 'jean', 'giovanni', 'lola', 'juergen', 'rafael']) {
        expect(info.voices.map((v) => v.id)).not.toContain(voice);
        expect(names).not.toContain(embedding(voice));
      }
    });

    it('never mentions voice cloning in its text', () => {
      const text = [info.name, info.description, info.license.summary, ...info.voices.map((v) => v.name)];
      for (const t of text) expect(t).not.toMatch(/clon/i);
    });
  });

  describe('phonon', () => {
    const files = engineFiles(DOWNLOADABLE_ENGINES.phonon);

    it('lists the voice table and 256136 bytes for each voice file', () => {
      expect(files.map((f) => f.name)).toContain('phonon-voices/voices.jsonl');
      const voices = files.filter((f) => /(^|\/)voices\/[^/]+\.safetensors$|default-voice\.safetensors$/.test(f.name));
      expect(voices.length).toBeGreaterThan(1);
      for (const f of voices) expect(f.bytes, f.name).toBe(256136);
    });

    it('lists the q8 GGUF weights that the WebAssembly runtime reads, 71.5 MB in all', () => {
      const names = files.map((f) => f.name);
      expect(names).toContain('phonon-31m-en/model.q8.gguf');
      expect(names).toContain('phonon-31m-en/tokenizer.json');
      expect(names).toContain('phonon-31m-en/config.json');
      expect(names).toContain('phonon-31m-en/default-voice.safetensors');
      expect(names.some((n) => n.endsWith('model.safetensors'))).toBe(false);
      expect(files).toHaveLength(31);
      expect(files.reduce((n, f) => n + f.bytes, 0)).toBe(71_499_253);
    });

    it('is the one engine that runs in the app window, on both processor types', () => {
      expect(DOWNLOADABLE_ENGINES.phonon).toMatchObject({ renderer: true, arch: ['arm64', 'x64'], runsWith: [] });
      expect(DOWNLOADABLE_CATALOG.find((i) => i.id === 'phonon')?.runtime).toBe('renderer');
      for (const [id, engine] of Object.entries(DOWNLOADABLE_ENGINES)) {
        if (id === 'phonon') continue;
        expect(engine.renderer, id).toBeUndefined();
        expect(engine.arch, id).toEqual(['arm64']);
        expect(DOWNLOADABLE_CATALOG.find((i) => i.id === id)?.runtime, id).toBe('helper');
      }
    });

    it('offers every catalog voice a file in the voice list would name', () => {
      const info = DOWNLOADABLE_CATALOG.find((i) => i.id === 'phonon')!;
      expect(info.voices).toHaveLength(26);
      expect(files.filter((f) => f.name.startsWith('phonon-voices/voices/'))).toHaveLength(25);
    });
  });
});
