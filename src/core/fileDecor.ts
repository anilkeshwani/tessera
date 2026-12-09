import { createSignal, type Accessor } from 'solid-js';
import type { App } from './app';

/** How the file explorer shows a path a feature knows more about (an encrypted note or a locked folder). */
export interface FileDecor {
  name?: string;
  icon?: string;
  badge?: 'locked' | 'unlocked' | 'warning';
  tip?: string;
}

export type FileDecorator = (path: string, isFolder: boolean) => FileDecor | undefined;

const slots = new WeakMap<App, [Accessor<FileDecorator | undefined>, (f: () => FileDecorator | undefined) => void]>();
const readers = new WeakMap<App, (path: string) => Promise<string>>();

function slot(app: App) {
  let s = slots.get(app);
  if (!s) slots.set(app, (s = createSignal<FileDecorator | undefined>()));
  return s;
}

/** Reactive: rows re-render when the decorator or the state it reads changes. */
export const fileDecor = (app: App, path: string, isFolder: boolean): FileDecor | undefined => slot(app)[0]()?.(path, isFolder);

export function setFileDecorator(app: App, fn: FileDecorator | undefined): void {
  slot(app)[1](() => fn);
}

/** Reads an unlocked encrypted note for an embed or hover preview; rejects while it is locked. */
export const encryptedReader = (app: App) => readers.get(app);

export function setEncryptedReader(app: App, fn: ((path: string) => Promise<string>) | undefined): void {
  if (fn) readers.set(app, fn);
  else readers.delete(app);
}
