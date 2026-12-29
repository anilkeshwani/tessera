import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * The user's own Hugging Face token, for a gated model whose terms they accepted: `HF_TOKEN`, or the
 * file `hf auth login` saves. Tessera never stores it and sends it only to huggingface.co.
 */
export async function huggingFaceToken(env: NodeJS.ProcessEnv = process.env, home = os.homedir()): Promise<string | undefined> {
  const hub = env.HF_HOME || path.join(env.XDG_CACHE_HOME || path.join(home, '.cache'), 'huggingface');
  const token = (env.HF_TOKEN || await readFile(env.HF_TOKEN_PATH || path.join(hub, 'token'), 'utf8').catch(() => '')).trim();
  // Tokens are printable ASCII without spaces (some are long signed ones); anything else must not reach a request header.
  return /^[\x21-\x7e]{8,4096}$/.test(token) ? token : undefined;
}
