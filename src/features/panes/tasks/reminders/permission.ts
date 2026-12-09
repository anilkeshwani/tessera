import type { App } from '@/core/app';
import { askOnce, createNotifier, type Notifier } from './notify';

const notifiers = new WeakMap<App, Notifier>();

/** One notifier per app, so click handlers are installed once. */
export function notifierFor(app: App): Notifier {
  let n = notifiers.get(app);
  if (!n) notifiers.set(app, (n = createNotifier()));
  return n;
}

/** Called right after the user sets a reminder: the only place Tessera asks for permission. */
export function ensurePermission(app: App): Promise<void> {
  return askOnce(app, notifierFor(app));
}
