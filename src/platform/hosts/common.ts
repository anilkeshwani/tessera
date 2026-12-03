import type { VaultFS } from '@/core/fs/VaultFS';
import { mapLimit } from '../concurrency';
import { DEMO_VAULT_NAME, demoVaultFiles } from '../demoVault';

export { DEMO_VAULT_NAME };

/** Writes the sample vault into an empty VaultFS. */
export async function writeDemoVault(fs: VaultFS): Promise<void> {
  const files = demoVaultFiles();
  await mapLimit(Object.entries(files), 4, async ([path, data]) => {
    if (typeof data === 'string') await fs.writeText(path, data);
    else await fs.writeBinary(path, data);
  });
}

/** Folder-safe vault name: no separators or characters that break wikilinks or Windows paths. */
export function cleanVaultName(name: string): string {
  return name.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '') || 'Vault';
}

export function randomId(): string {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** "Name", "Name 2", ... against a set of taken names, compared case-insensitively. */
export function uniqueName(name: string, taken: Iterable<string>): string {
  const lower = new Set([...taken].map((t) => t.toLowerCase()));
  let candidate = name;
  for (let i = 2; lower.has(candidate.toLowerCase()); i++) candidate = `${name} ${i}`;
  return candidate;
}
