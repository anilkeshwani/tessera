import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { NativeVault } from '../src/platform/tesseraNative';

interface RegistryFile {
  vaults: NativeVault[];
  lastOpenedId: string | null;
}

/** Vault list persisted as JSON in the userData folder. Writes are atomic and synchronous (the file is tiny). */
export class VaultRegistry {
  private data: RegistryFile = { vaults: [], lastOpenedId: null };

  constructor(private file: string) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<RegistryFile>;
      this.data.vaults = (parsed.vaults ?? []).filter((v) => v && typeof v.id === 'string' && typeof v.path === 'string');
      this.data.lastOpenedId = parsed.lastOpenedId ?? null;
    } catch {
      // First launch or unreadable file: start empty.
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  list(): NativeVault[] {
    return this.data.vaults.map((v) => ({ ...v }));
  }

  get(id: string): NativeVault | null {
    return this.data.vaults.find((v) => v.id === id) ?? null;
  }

  /** Registers a folder, or returns the existing record when the folder is already a vault. */
  add(folder: string, name = path.basename(folder)): NativeVault {
    const abs = path.resolve(folder);
    const existing = this.data.vaults.find((v) => v.path === abs);
    if (existing) return { ...existing };
    const vault: NativeVault = { id: crypto.randomUUID(), name, path: abs, lastOpened: 0 };
    this.data.vaults.push(vault);
    this.save();
    return { ...vault };
  }

  remove(id: string): void {
    this.data.vaults = this.data.vaults.filter((v) => v.id !== id);
    if (this.data.lastOpenedId === id) this.data.lastOpenedId = null;
    this.save();
  }

  markOpened(id: string): void {
    const v = this.get(id);
    if (!v) return;
    const rec = this.data.vaults.find((x) => x.id === id)!;
    rec.lastOpened = Date.now();
    this.data.lastOpenedId = id;
    this.save();
  }

  lastOpenedId(): string | null {
    const id = this.data.lastOpenedId;
    return id && this.get(id) ? id : null;
  }
}

/** First free folder name: "Name", "Name 2", "Name 3"... */
export function uniqueFolder(parent: string, name: string): string {
  let candidate = path.join(parent, name);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(parent, `${name} ${i}`);
  return candidate;
}
