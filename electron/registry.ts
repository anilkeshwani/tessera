import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { NativeRemoteVault, NativeVault } from '../src/platform/tesseraNative';

interface RegistryFile {
  vaults: NativeVault[];
  lastOpenedId: string | null;
}

const isStr = (v: unknown): v is string => typeof v === 'string';

/** A well-formed local or remote record, copied without unknown fields; null for anything else. */
export function parseVaultRecord(raw: unknown): NativeVault | null {
  const v = raw as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || !isStr(v.id) || !v.id) return null;
  const name = isStr(v.name) ? v.name : '';
  const lastOpened = typeof v.lastOpened === 'number' && Number.isFinite(v.lastOpened) ? v.lastOpened : 0;
  if (v.remote === undefined) return isStr(v.path) ? { id: v.id, name, path: v.path, lastOpened } : null;
  const r = v.remote as Record<string, unknown> | null;
  // A record with both shapes is ambiguous, so it is dropped like any other malformed one.
  if (v.path !== undefined || !r || typeof r !== 'object' || !isStr(r.host) || !r.host || !isStr(r.path) || !r.path.startsWith('/')) return null;
  if (r.nodePath !== undefined && !isStr(r.nodePath)) return null;
  const remote: NativeRemoteVault['remote'] = { host: r.host, path: r.path };
  if (isStr(r.nodePath)) remote.nodePath = r.nodePath;
  return { id: v.id, name, remote, lastOpened };
}

/** Last segment of a POSIX path, ignoring trailing slashes; '/' for the root. */
export function remoteBaseName(p: string): string {
  return p.split('/').filter(Boolean).pop() ?? '/';
}

const copy = (v: NativeVault): NativeVault => (v.remote ? { ...v, remote: { ...v.remote } } : { ...v });

/** Vault list persisted as JSON in the userData folder. Writes are atomic and synchronous (the file is tiny). */
export class VaultRegistry {
  private data: RegistryFile = { vaults: [], lastOpenedId: null };

  constructor(private file: string) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<RegistryFile>;
      const raw: unknown[] = Array.isArray(parsed.vaults) ? parsed.vaults : [];
      this.data.vaults = raw.map(parseVaultRecord).filter((v): v is NativeVault => v !== null);
      this.data.lastOpenedId = isStr(parsed.lastOpenedId) ? parsed.lastOpenedId : null;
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
    return this.data.vaults.map(copy);
  }

  get(id: string): NativeVault | null {
    const v = this.data.vaults.find((x) => x.id === id);
    return v ? copy(v) : null;
  }

  /** Registers a folder, or returns the existing record when the folder is already a vault. */
  add(folder: string, name = path.basename(folder)): NativeVault {
    const abs = path.resolve(folder);
    const existing = this.data.vaults.find((v) => !v.remote && v.path === abs);
    if (existing) return copy(existing);
    const vault: NativeVault = { id: crypto.randomUUID(), name, path: abs, lastOpened: 0 };
    this.data.vaults.push(vault);
    this.save();
    return copy(vault);
  }

  /**
   * Registers a folder on an SSH host, or returns the existing record for the same host and path.
   * The caller validates the host and path; this only normalizes trailing slashes.
   */
  addRemote(host: string, folder: string, name?: string, nodePath?: string): NativeRemoteVault {
    const clean = folder.length > 1 ? folder.replace(/\/+$/, '') : folder;
    const existing = this.data.vaults.find((v): v is NativeRemoteVault => !!v.remote && v.remote.host === host && v.remote.path === clean);
    if (existing) return copy(existing) as NativeRemoteVault;
    const remote: NativeRemoteVault['remote'] = { host, path: clean };
    if (nodePath) remote.nodePath = nodePath;
    const vault: NativeRemoteVault = { id: crypto.randomUUID(), name: name?.trim() || remoteBaseName(clean), remote, lastOpened: 0 };
    this.data.vaults.push(vault);
    this.save();
    return copy(vault) as NativeRemoteVault;
  }

  remove(id: string): void {
    this.data.vaults = this.data.vaults.filter((v) => v.id !== id);
    if (this.data.lastOpenedId === id) this.data.lastOpenedId = null;
    this.save();
  }

  markOpened(id: string): void {
    const rec = this.data.vaults.find((x) => x.id === id);
    if (!rec) return;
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
