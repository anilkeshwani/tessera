import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { CapacitorFS } from '@/core/fs/capacitor';
import { platform } from '../platform';
import type { VaultHost, VaultInfo } from '../vaults';
import { dropVaultStashes } from '@/core/stashKey';
import { cleanVaultName, DEMO_VAULT_NAME, uniqueName, writeDemoVault } from './common';

/**
 * Entries are either app-managed (`Documents/Tessera/<id>`, `id` is the folder name) or point at a
 * shared-storage folder by absolute path (Android "all files access" mode).
 */
interface Entry {
  id: string;
  name: string;
  absolute?: string;
  lastOpened: number;
}
interface Registry {
  vaults: Entry[];
  lastOpenedId: string | null;
}

/** Native helper in android/.../AllFilesAccessPlugin.java, created by scripts/setup_native_projects.mjs. */
interface AllFilesAccessPlugin {
  isGranted(): Promise<{ granted: boolean }>;
  /**
   * Shows the "All files access" settings page when the grant is missing, then the system folder
   * picker. `path` is the chosen folder as a file system path, or null when the user cancelled,
   * refused the grant or picked a folder outside local storage.
   */
  pickFolder(): Promise<{ granted: boolean; path: string | null }>;
}
const AllFilesAccess = registerPlugin<AllFilesAccessPlugin>('AllFilesAccess');

const ROOT = 'Tessera';
const REGISTRY_PATH = 'tessera-vaults.json';

async function loadRegistry(): Promise<Registry> {
  try {
    const r = await Filesystem.readFile({ path: REGISTRY_PATH, directory: Directory.Library, encoding: Encoding.UTF8 });
    const parsed = JSON.parse(r.data as string) as Registry;
    if (Array.isArray(parsed.vaults)) return { vaults: parsed.vaults, lastOpenedId: parsed.lastOpenedId ?? null };
  } catch {
    // First launch.
  }
  return { vaults: [], lastOpenedId: null };
}

const saveRegistry = (r: Registry) =>
  Filesystem.writeFile({ path: REGISTRY_PATH, directory: Directory.Library, encoding: Encoding.UTF8, data: JSON.stringify(r), recursive: true });

const fsFor = (e: Entry) => new CapacitorFS(e.name, e.absolute ? { absolute: e.absolute } : { directory: Directory.Documents, path: `${ROOT}/${e.id}` }, { id: e.id });

/**
 * Keeps the status and navigation bar icons readable when the app theme differs from the system
 * theme. Edge-to-edge bars are transparent, so the icon color must follow the page, which marks
 * its theme with `theme-dark` or `theme-light` on <html>.
 */
function followThemeWithSystemBars(): void {
  const html = document.documentElement;
  let last = '';
  const apply = () => {
    const style = html.classList.contains('theme-dark') ? SystemBarsStyle.Dark : html.classList.contains('theme-light') ? SystemBarsStyle.Light : SystemBarsStyle.Default;
    if (style === last) return;
    last = style;
    void SystemBars.setStyle({ style }).catch(() => {});
  };
  new MutationObserver(apply).observe(html, { attributes: true, attributeFilter: ['class'] });
  apply();
}

/** Mobile host: vaults sit in Documents/Tessera (Files-visible on iOS) or, on Android, in a shared folder. */
export function createCapacitorHost(): VaultHost {
  if (Capacitor.isNativePlatform()) followThemeWithSystemBars();
  // On iOS the app's Documents folder appears in Files as a folder named after the app, holding Tessera/.
  const where = platform.isIOS ? `On My ${/iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone'} > Tessera > Tessera` : 'Documents/Tessera';
  const info = (e: Entry): VaultInfo => ({ id: e.id, name: e.name, location: e.absolute ?? `${where} > ${e.name}`, locationIsPath: !!e.absolute, lastOpened: e.lastOpened });

  /** Folders that appeared in Documents/Tessera (copied in with the Files app) join the registry. */
  async function discover(reg: Registry): Promise<boolean> {
    let changed = false;
    try {
      const { files } = await Filesystem.readdir({ path: ROOT, directory: Directory.Documents });
      for (const f of files) {
        if (f.type !== 'directory' || f.name.startsWith('.') || reg.vaults.some((v) => !v.absolute && v.id === f.name)) continue;
        reg.vaults.push({ id: f.name, name: f.name, lastOpened: 0 });
        changed = true;
      }
    } catch {
      // Folder not created yet.
    }
    return changed;
  }

  async function createVault(name: string): Promise<{ entry: Entry; fs: CapacitorFS }> {
    const reg = await loadRegistry();
    await discover(reg);
    const clean = uniqueName(cleanVaultName(name), reg.vaults.map((v) => v.name));
    const entry: Entry = { id: clean, name: clean, lastOpened: 0 };
    const fs = fsFor(entry);
    await fs.ensureRoot();
    reg.vaults.push(entry);
    await saveRegistry(reg);
    return { entry, fs };
  }

  const host: VaultHost = {
    async list() {
      const reg = await loadRegistry();
      if (await discover(reg)) await saveRegistry(reg);
      return reg.vaults.map(info);
    },
    async open(id) {
      const reg = await loadRegistry();
      const entry = reg.vaults.find((v) => v.id === id);
      if (!entry) throw new Error(`Unknown vault: ${id}`);
      entry.lastOpened = Date.now();
      reg.lastOpenedId = id;
      await saveRegistry(reg);
      const fs = fsFor(entry);
      await fs.ensureRoot();
      return fs;
    },
    async create(name) {
      return info((await createVault(name)).entry);
    },
    async createDemo() {
      const { entry, fs } = await createVault(DEMO_VAULT_NAME);
      await writeDemoVault(fs);
      return info(entry);
    },
    async remove(id, deleteFiles) {
      const reg = await loadRegistry();
      const entry = reg.vaults.find((v) => v.id === id);
      reg.vaults = reg.vaults.filter((v) => v.id !== id);
      if (reg.lastOpenedId === id) reg.lastOpenedId = null;
      await saveRegistry(reg);
      dropVaultStashes(id);
      // Never erase a user-chosen shared folder; only app-managed vaults are deleted on request.
      if (entry && !entry.absolute && deleteFiles === true) await Filesystem.rmdir({ path: `${ROOT}/${entry.id}`, directory: Directory.Documents, recursive: true }).catch(() => {});
    },
    async lastOpenedId() {
      const reg = await loadRegistry();
      return reg.lastOpenedId && reg.vaults.some((v) => v.id === reg.lastOpenedId) ? reg.lastOpenedId : null;
    },
  };

  if (Capacitor.getPlatform() === 'android') {
    /**
     * Registers a folder in shared storage as a vault. Asks for "all files access" first when it is
     * missing, because without it Android hides files that other apps put in the folder.
     */
    host.pickFolder = async () => {
      const { path } = await AllFilesAccess.pickFolder();
      const absolute = path?.trim().replace(/\/+$/, '');
      if (!absolute?.startsWith('/')) return null;
      const reg = await loadRegistry();
      const existing = reg.vaults.find((v) => v.absolute === absolute);
      if (existing) return info(existing);
      const name = absolute.slice(absolute.lastIndexOf('/') + 1) || 'Vault';
      const entry: Entry = { id: `path:${absolute}`, name, absolute, lastOpened: 0 };
      await fsFor(entry).ensureRoot();
      reg.vaults.push(entry);
      await saveRegistry(reg);
      return info(entry);
    };
  }
  return host;
}
