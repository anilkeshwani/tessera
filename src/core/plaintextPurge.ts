/**
 * Caches that keep a copy of a note's text register here, so encrypting the note can erase that
 * copy. Each purger removes everything it holds for `path` and resolves when done.
 */
type Purger = (path: string) => Promise<void>;

const purgers = new Set<Purger>();

export function registerPlaintextPurger(fn: Purger): () => void {
  purgers.add(fn);
  return () => purgers.delete(fn);
}

/** Rejects when any cache could not erase its copy, after every cache was asked: the caller must not go on as if the plaintext were gone. */
export async function purgePlaintext(path: string): Promise<void> {
  const failed = (await Promise.allSettled([...purgers].map((fn) => fn(path)))).filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length) throw new Error(`A saved copy of "${path}" could not be erased: ${(failed[0].reason as Error)?.message ?? failed[0].reason}`);
}
