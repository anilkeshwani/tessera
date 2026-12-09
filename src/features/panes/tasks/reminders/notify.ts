import type { App } from '@/core/app';

export interface ShownNotification {
  id: string;
  title: string;
  body: string;
  /** Buttons, where the platform shows them (the desktop app on macOS). */
  actions?: { id: string; label: string }[];
}

/** Shows system notifications: Electron's in the desktop app, the Notifications API in a browser. */
export interface Notifier {
  readonly kind: 'desktop' | 'web' | 'none';
  /** "granted" when notifications can be shown now. */
  state(): 'granted' | 'default' | 'denied' | 'unsupported';
  request(): Promise<'granted' | 'default' | 'denied' | 'unsupported'>;
  show(n: ShownNotification): Promise<boolean>;
  close(id: string): void;
  onAction(fn: (id: string, action?: string) => void): () => void;
}

export function createNotifier(): Notifier {
  const native = window.tesseraNative?.notifications;
  if (native) {
    return {
      kind: 'desktop',
      // The system asks the user on first use and keeps the answer in its own settings.
      state: () => 'granted',
      request: async () => 'granted',
      show: (n) => native.show(n).catch(() => false),
      close: (id) => void native.close(id).catch(() => {}),
      onAction: (fn) => native.onAction(fn),
    };
  }
  if (typeof Notification === 'undefined') {
    return { kind: 'none', state: () => 'unsupported', request: async () => 'unsupported', show: async () => false, close: () => {}, onAction: () => () => {} };
  }
  const listeners = new Set<(id: string, action?: string) => void>();
  const shown = new Map<string, Notification>();
  return {
    kind: 'web',
    state: () => Notification.permission,
    request: async () => {
      if (Notification.permission !== 'default') return Notification.permission;
      try {
        return await Notification.requestPermission();
      } catch {
        return Notification.permission;
      }
    },
    show: async (n) => {
      if (Notification.permission !== 'granted') return false;
      try {
        shown.get(n.id)?.close();
        const note = new Notification(n.title, { body: n.body, tag: n.id, icon: '/icons/pwa-192.png' });
        note.onclick = () => {
          window.focus();
          note.close();
          for (const fn of listeners) fn(n.id);
        };
        note.onclose = () => shown.delete(n.id);
        shown.set(n.id, note);
        return true;
      } catch {
        return false;
      }
    },
    close: (id) => shown.get(id)?.close(),
    onAction: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

const asked = new WeakSet<App>();

/** Asks for notification permission the first time the user sets a reminder, never before. */
export async function askOnce(app: App, notifier: Notifier): Promise<void> {
  if (asked.has(app) || notifier.state() !== 'default') return;
  asked.add(app);
  const r = await notifier.request();
  if (r === 'denied') app.ui.notice('Notifications are blocked for Tessera, so reminders show only in the app.');
}
