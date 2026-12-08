import { createSignal, type Accessor, type Setter } from 'solid-js';
import type { App } from '@/core/app';

// Per App, like `openDocs`, so the status indicator can read it without loading the journal.
const counts = new WeakMap<App, [Accessor<number>, Setter<number>]>();

function slot(app: App): [Accessor<number>, Setter<number>] {
  let s = counts.get(app);
  if (!s) counts.set(app, (s = createSignal(0)));
  return s;
}

/** Number of notes of `app`'s remote vault with edits saved only on this computer, waiting for the server. */
export function pendingChanges(app: App): Accessor<number> {
  return slot(app)[0];
}

export function setPendingChanges(app: App, n: number): void {
  slot(app)[1](n);
}
