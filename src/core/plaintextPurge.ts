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

export async function purgePlaintext(path: string): Promise<void> {
  await Promise.all([...purgers].map((fn) => fn(path).catch((err) => console.warn(`purging the plaintext of ${path} failed`, err))));
}
