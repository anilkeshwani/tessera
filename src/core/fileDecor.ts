import { createSignal } from 'solid-js';

/** How the file explorer shows a path a feature knows more about (an encrypted note or a locked folder). */
export interface FileDecor {
  name?: string;
  icon?: string;
  /** Icon shown after the name, and its class. */
  badge?: string;
  tone?: string;
  tip?: string;
  /** Encrypted and locked: views offer no editing controls. */
  locked?: boolean;
}

export type FileDecorator = (path: string, isFolder: boolean) => FileDecor | undefined;

// One decorator per window: only the encryption feature sets it.
const [decorator, setDecorator] = createSignal<FileDecorator>();

/** Reactive: rows re-render when the decorator or the state it reads changes. */
export const fileDecor = (path: string, isFolder: boolean) => decorator()?.(path, isFolder);

export const setFileDecorator = (fn?: FileDecorator) => setDecorator(() => fn);
