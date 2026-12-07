import { platform } from './platform';
import type { VaultHost } from './vaults';

let cached: VaultHost | null = null;

/** Wraps a host that loads on first use, so each shell's storage code stays out of the other bundles. */
function lazyHost(load: () => Promise<VaultHost>): VaultHost {
  let p: Promise<VaultHost> | null = null;
  const get = () => (p ??= load());
  const host: VaultHost = {
    list: async () => (await get()).list(),
    open: async (id) => (await get()).open(id),
    create: async (name) => (await get()).create(name),
    createDemo: async () => (await get()).createDemo(),
    remove: async (id, deleteFiles) => (await get()).remove(id, deleteFiles),
    lastOpenedId: async () => (await get()).lastOpenedId(),
  };
  // Folder pickers exist on desktop and on Android only; the UI checks for the method.
  if (platform.shell === 'electron' || (platform.shell === 'capacitor' && platform.isAndroid)) host.pickFolder = async () => (await get()).pickFolder?.() ?? null;
  if (platform.shell === 'electron') host.addRemote = async (...a) => (await get()).addRemote!(...a);
  return host;
}

/** The vault registry of the running shell: Electron folders, Capacitor documents or browser storage. */
export function getVaultHost(): VaultHost {
  if (cached) return cached;
  cached = lazyHost(async () => {
    if (platform.shell === 'electron') return (await import('./hosts/electron')).createElectronHost();
    if (platform.shell === 'capacitor') return (await import('./hosts/capacitor')).createCapacitorHost();
    return (await import('./hosts/web')).createWebHost();
  });
  return cached;
}
