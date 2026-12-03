import { platform } from './platform';

export interface PwaOptions {
  /** Called when a new version is installed and waiting. Call `apply()` to activate it and reload. */
  onUpdateReady?: (apply: () => void) => void;
  onOfflineReady?: () => void;
}

/**
 * Registers the offline-first service worker. Does nothing outside the web shell, in dev builds or
 * where service workers are missing. The waiting version activates on the next launch unless `apply` runs.
 */
export async function registerServiceWorker(opts: PwaOptions = {}): Promise<void> {
  if (platform.shell !== 'web' || import.meta.env.DEV || !('serviceWorker' in navigator)) return;
  const { registerSW } = await import('virtual:pwa-register');
  const update = registerSW({
    onNeedRefresh: () => opts.onUpdateReady?.(() => void update(true)),
    onOfflineReady: () => opts.onOfflineReady?.(),
  });
}
