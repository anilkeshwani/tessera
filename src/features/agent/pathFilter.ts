const DELAY_MS = 120;
const MAX_MATCHES = 200;

/**
 * A filter of vault entries for a picker, by a part of their path. The paths are prepared once. A vault can
 * hold many thousands of them, so a search waits until the typing pauses and ends at the first 200 matches.
 */
export function createPathFilter<T extends { path: string }>(entries: readonly T[]): (query: string) => T[] | Promise<T[]> {
  const all = entries.map((entry) => ({ entry, lower: entry.path.toLowerCase() }));
  let cancel: (() => void) | undefined;
  const search = (needle: string): T[] => {
    const found: T[] = [];
    for (const { entry, lower } of all) {
      if (lower.includes(needle) && found.push(entry) === MAX_MATCHES) break;
    }
    return found;
  };
  return (query) => {
    cancel?.();
    cancel = undefined;
    if (!query) return search('');
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(search(query.toLowerCase())), DELAY_MS);
      cancel = () => {
        clearTimeout(timer);
        resolve([]);
      };
    });
  };
}
