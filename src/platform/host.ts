import { MemoryFS } from '@/core/fs/memory';
import type { VaultHost, VaultInfo } from './vaults';

// Placeholder host with one in-memory vault. Replaced by the per-shell hosts.
const info: VaultInfo = { id: 'memory', name: 'Scratch vault', location: 'In memory', lastOpened: 0 };
const fs = new MemoryFS(info.name, { 'Welcome.md': '# Welcome\n\nThis vault lives in memory. See [[Second note]].\n', 'Second note.md': 'Back to [[Welcome]].\n' });

export function getVaultHost(): VaultHost {
  return {
    list: async () => [info],
    open: async () => fs,
    create: async () => info,
    createDemo: async () => info,
    remove: async () => {},
    lastOpenedId: async () => info.id,
  };
}
