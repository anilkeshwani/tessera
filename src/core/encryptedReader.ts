import type { App } from './app';

const readers = new WeakMap<App, (path: string) => Promise<string>>();

/** Reads an unlocked encrypted note for an embed or hover preview; rejects while it is locked. */
export const encryptedReader = (app: App) => readers.get(app);

export function setEncryptedReader(app: App, fn: ((path: string) => Promise<string>) | undefined): void {
  if (fn) readers.set(app, fn);
  else readers.delete(app);
}
