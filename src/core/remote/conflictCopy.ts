import type { Vault } from '@/core/vault';
import { fsErrorCode } from './fsErrorCode';

/** Names a conflict copy tries on a remote vault before giving up. */
export const MAX_COPY_NAMES = 20;

/**
 * Writes `text` as a new file at the name `pick` chooses and returns that path. `pick` gets an
 * `exists` test and returns the first name it accepts. The local index can miss a file the server
 * has, so on a remote vault the create is exclusive (`{ absent: true }`) and a name the server
 * refuses with `ECONFLICT` counts as taken for the next pick.
 */
export async function createConflictCopy(vault: Vault, pick: (exists: (p: string) => boolean) => string, text: string | Uint8Array): Promise<string> {
  if (vault.fs.kind !== 'remote') {
    const path = pick((p) => !!vault.findCaseInsensitive(p));
    await vault.create(path, text);
    return path;
  }
  const taken = new Set<string>();
  const exists = (p: string) => taken.has(p.toLowerCase()) || !!vault.findCaseInsensitive(p);
  for (let attempt = 1; ; attempt++) {
    const path = pick(exists);
    try {
      await vault.create(path, text, { expect: { absent: true } });
      return path;
    } catch (err) {
      if (fsErrorCode(err) !== 'ECONFLICT' || attempt >= MAX_COPY_NAMES) throw err;
      taken.add(path.toLowerCase());
    }
  }
}
