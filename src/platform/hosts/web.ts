import type { VaultFS } from '@/core/fs/VaultFS';
import { MemoryFS } from '@/core/fs/memory';
import { OpfsFS, opfsAvailable, requestPersistence } from '@/core/fs/opfs';
import type { VaultHost, VaultInfo } from '../vaults';
import { dropVaultStashes } from '@/core/stashKey';
import { cleanVaultName, DEMO_VAULT_NAME, randomId, uniqueName, writeDemoVault } from './common';

interface Entry {
  id: string;
  name: string;
  lastOpened: number;
}
interface Registry {
  vaults: Entry[];
  lastOpenedId: string | null;
}

const KEY = 'tessera:vaults';

function load(): Registry {
  try {
    const r = JSON.parse(localStorage.getItem(KEY) ?? '') as Registry;
    if (Array.isArray(r.vaults)) return { vaults: r.vaults, lastOpenedId: r.lastOpenedId ?? null };
  } catch {
    // No registry yet.
  }
  return { vaults: [], lastOpenedId: null };
}

const save = (r: Registry) => localStorage.setItem(KEY, JSON.stringify(r));

/** Browser host: vaults live in OPFS, with an in-memory fallback when the browser has none. */
export function createWebHost(): VaultHost {
  const useOpfs = opfsAvailable();
  const memory = new Map<string, MemoryFS>();
  const location = useOpfs ? 'Stored in this browser' : 'In memory (this browser has no file storage)';
  const info = (e: Entry): VaultInfo => ({ id: e.id, name: e.name, location, lastOpened: e.lastOpened });

  async function createVault(name: string): Promise<{ entry: Entry; fs: VaultFS }> {
    const reg = load();
    const clean = uniqueName(cleanVaultName(name), reg.vaults.map((v) => v.name));
    const entry: Entry = { id: `${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'vault'}-${randomId()}`, name: clean, lastOpened: 0 };
    const fs: VaultFS = useOpfs ? await OpfsFS.open(entry.id, entry.name) : (memory.set(entry.id, new MemoryFS(entry.name)), memory.get(entry.id)!);
    reg.vaults.push(entry);
    save(reg);
    return { entry, fs };
  }

  return {
    async list() {
      return load().vaults.map(info);
    },
    async open(id) {
      const reg = load();
      const entry = reg.vaults.find((v) => v.id === id);
      if (!entry) throw new Error(`Unknown vault: ${id}`);
      entry.lastOpened = Date.now();
      reg.lastOpenedId = id;
      save(reg);
      void requestPersistence();
      if (useOpfs) return OpfsFS.open(entry.id, entry.name);
      let fs = memory.get(id);
      if (!fs) memory.set(id, (fs = new MemoryFS(entry.name)));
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
      const reg = load();
      reg.vaults = reg.vaults.filter((v) => v.id !== id);
      if (reg.lastOpenedId === id) reg.lastOpenedId = null;
      save(reg);
      memory.delete(id);
      dropVaultStashes(id);
      // The browser owns this storage, so forgetting a vault without erasing it would only orphan the data.
      if (useOpfs && deleteFiles !== false) await OpfsFS.destroy(id);
    },
    async lastOpenedId() {
      const reg = load();
      return reg.lastOpenedId && reg.vaults.some((v) => v.id === reg.lastOpenedId) ? reg.lastOpenedId : null;
    },
  };
}
