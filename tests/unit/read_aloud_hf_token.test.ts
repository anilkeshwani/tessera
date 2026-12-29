import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { huggingFaceToken } from '../../electron/readAloud/hfToken';

describe('the saved Hugging Face token', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), 'tessera-hf-token-'));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const save = async (file: string, text: string) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  };

  it('is absent when nothing is saved', async () => {
    expect(await huggingFaceToken({}, home)).toBeUndefined();
  });

  it('comes from the file hf auth login writes, in the default place or under HF_HOME', async () => {
    await save(path.join(home, '.cache', 'huggingface', 'token'), 'hf_synthetic0001\n');
    await save(path.join(home, 'hub', 'token'), 'hf_synthetic0002');
    expect(await huggingFaceToken({}, home)).toBe('hf_synthetic0001');
    expect(await huggingFaceToken({ HF_HOME: path.join(home, 'hub') }, home)).toBe('hf_synthetic0002');
  });

  it('prefers HF_TOKEN from the environment', async () => {
    await save(path.join(home, '.cache', 'huggingface', 'token'), 'hf_synthetic0001');
    expect(await huggingFaceToken({ HF_TOKEN: 'hf_synthetic0003' }, home)).toBe('hf_synthetic0003');
  });

  it('accepts a long signed token', async () => {
    const token = `hf_${'a1B2.c3-D4_'.repeat(70)}`;
    expect(await huggingFaceToken({ HF_TOKEN: token }, home)).toBe(token);
  });

  it('reads the saved file when the variables are set but empty', async () => {
    await save(path.join(home, '.cache', 'huggingface', 'token'), 'hf_synthetic0001');
    expect(await huggingFaceToken({ HF_TOKEN: '', HF_HOME: '', XDG_CACHE_HOME: '' }, home)).toBe('hf_synthetic0001');
  });

  it('refuses text that could not be a token, so it never reaches a header', async () => {
    await save(path.join(home, '.cache', 'huggingface', 'token'), 'hf_synthetic0001\r\nX-Other: 1');
    expect(await huggingFaceToken({}, home)).toBeUndefined();
    expect(await huggingFaceToken({ HF_TOKEN: 'two words' }, home)).toBeUndefined();
  });
});
