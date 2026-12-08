import { ElectronFS, nativeApi, RemoteFS } from '@/core/fs/electron';
import type { NativeVault } from '../tesseraNative';
import type { VaultHost, VaultInfo } from '../vaults';
import { DEMO_VAULT_NAME, writeDemoVault } from './common';

const info = (v: NativeVault): VaultInfo => v.remote
  ? { id: v.id, name: v.name, location: `${v.remote.host}:${v.remote.path}`, locationIsPath: false, remote: true, lastOpened: v.lastOpened }
  : { id: v.id, name: v.name, location: v.path, locationIsPath: true, lastOpened: v.lastOpened };

/** Desktop host: vaults are real folders; the registry lives in the main process (userData/vaults.json). */
export function createElectronHost(): VaultHost {
  const api = nativeApi();
  return {
    async list() {
      return (await api.vaults.list()).map(info);
    },
    async open(id) {
      const v = await api.vaults.get(id);
      if (!v) throw new Error(`Unknown vault: ${id}`);
      await api.vaults.markOpened(id);
      return v.remote ? new RemoteFS(v) : new ElectronFS(v);
    },
    async create(name) {
      const v = await api.vaults.create(name);
      return v && info(v);
    },
    async pickFolder() {
      const v = await api.vaults.pick();
      return v && info(v);
    },
    async createDemo() {
      const v = await api.vaults.createInDocuments(DEMO_VAULT_NAME);
      await writeDemoVault(new ElectronFS(v));
      return info(v);
    },
    async addRemote(host, path, name, nodePath) {
      const r = api.remote;
      if (!r) throw new Error('ENOTSUP: remote vaults need a newer desktop app');
      return info(await r.add(host, path, name, nodePath));
    },
    async remove(id, deleteFiles) {
      await api.vaults.remove(id, deleteFiles === true);
    },
    async lastOpenedId() {
      // A window opened for one vault carries its id in the URL; otherwise fall back to the last one used.
      const fromUrl = new URLSearchParams(location.search).get('vault');
      if (fromUrl && (await api.vaults.get(fromUrl))) return fromUrl;
      return api.vaults.lastOpenedId();
    },
  };
}
