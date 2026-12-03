// Stands in for vite-plugin-pwa's virtual module in the Electron and Capacitor builds, which ship no service worker.
export function registerSW(): (reload?: boolean) => Promise<void> {
  return async () => {};
}
