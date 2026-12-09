import {
  createLock,
  decryptFile,
  encryptFile,
  EncryptionError,
  type FileHeader,
  type LockFile,
  type LockKey,
  type NamesMode,
  readFileHeader,
  rotateKey,
  unwrapKey,
  unwrapWithRecovery,
  wrapForRecovery,
  wrapKey,
} from './format';

export interface UnlockInfo {
  uid: string;
  generation: number;
  names: NamesMode;
  /** SHA-256 of the current and recovery recipients, for the per-device pin. */
  pin: string;
  /** SHA-256 pins of every lock key in the key file, current and retired. */
  knownPins: string[];
}

/** A header as the UI thread supplies it; the core fills in the lock uid. */
export type HeaderInput = Omit<FileHeader, 'v' | 'lock'>;

/**
 * Holds unlocked lock keys and does every cryptographic operation. It runs inside the crypto
 * worker, so keys never enter the UI thread; tests call it directly.
 */
export interface CryptoApi {
  create(lockId: string, password: string, opts: { hint: string; names: NamesMode; logN?: number }): Promise<{ lockFile: LockFile; keyFile: string; recoveryKey: string; info: UnlockInfo }>;
  unlock(lockId: string, keyFile: string, password: string): Promise<UnlockInfo>;
  unlockWithRecovery(lockId: string, lockFile: LockFile, recoveryKey: string): Promise<UnlockInfo>;
  /** A new key file for an unlocked lock, wrapped with `password`. Lock keys stay the same. */
  rewrap(lockId: string, password: string, logN?: number): Promise<string>;
  /**
   * New lock and recovery keys; the old lock keys become retired. Returns what to write; the new
   * keys take effect only on `commitRotation`, after the caller wrote the key file.
   */
  rotate(lockId: string, password: string, logN?: number): Promise<{ keyFile: string; recoveryWrap: string; recoveryKey: string; info: UnlockInfo }>;
  commitRotation(lockId: string): Promise<void>;
  encrypt(lockId: string, header: HeaderInput, data: Uint8Array): Promise<Uint8Array>;
  decrypt(lockId: string, data: Uint8Array): Promise<{ header: FileHeader; data: Uint8Array; retired: boolean }>;
  readHeader(lockId: string, data: Uint8Array): Promise<{ header: FileHeader; retired: boolean }>;
  /** True when `ciphertext` decrypts under the current key to `header` and bytes whose SHA-256 is `sha256`. */
  verify(lockId: string, ciphertext: Uint8Array, sha256: string, header: HeaderInput): Promise<boolean>;
  rename(oldId: string, newId: string): Promise<void>;
  lock(lockId: string): Promise<void>;
  lockAll(): Promise<void>;
  unlocked(): Promise<string[]>;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}

async function infoOf(key: LockKey): Promise<UnlockInfo> {
  const { identityToRecipient } = await import('age-encryption');
  const knownPins = await Promise.all(key.identities.map(async (id) => sha256Hex(await identityToRecipient(id))));
  return { uid: key.uid, generation: key.generation, names: key.names, pin: knownPins[0], knownPins };
}

export function createCryptoCore(): CryptoApi {
  const keys = new Map<string, LockKey>();
  const pending = new Map<string, LockKey>();
  const need = (id: string) => {
    const k = keys.get(id);
    if (!k) throw new EncryptionError('wrong-key', 'This item is locked.');
    return k;
  };
  const full = (key: LockKey, h: HeaderInput): FileHeader => ({ v: 1, lock: key.uid, ...h });
  return {
    async create(lockId, password, opts) {
      const made = await createLock(password, { hint: opts.hint, names: opts.names, logN: opts.logN });
      keys.set(lockId, made.key);
      return { lockFile: made.lockFile, keyFile: made.keyFile, recoveryKey: made.recoveryKey, info: await infoOf(made.key) };
    },
    async unlock(lockId, keyFile, password) {
      const key = await unwrapKey(keyFile, password);
      keys.set(lockId, key);
      return infoOf(key);
    },
    async unlockWithRecovery(lockId, lockFile, recoveryKey) {
      const key = await unwrapWithRecovery(lockFile, recoveryKey);
      keys.set(lockId, key);
      return infoOf(key);
    },
    async rewrap(lockId, password, logN) {
      return wrapKey(need(lockId), password, logN);
    },
    async rotate(lockId, password, logN) {
      const { key, recoveryKey } = await rotateKey(need(lockId));
      const keyFile = await wrapKey(key, password, logN);
      const recoveryWrap = await wrapForRecovery(key);
      pending.set(lockId, key);
      return { keyFile, recoveryWrap, recoveryKey, info: await infoOf(key) };
    },
    async commitRotation(lockId) {
      const key = pending.get(lockId);
      if (!key) throw new Error('No key change is pending.');
      pending.delete(lockId);
      keys.set(lockId, key);
    },
    async encrypt(lockId, header, data) {
      const key = need(lockId);
      return encryptFile(key, full(key, header), data);
    },
    async decrypt(lockId, data) {
      return decryptFile(need(lockId).identities, data);
    },
    async readHeader(lockId, data) {
      return readFileHeader(need(lockId).identities, data);
    },
    async verify(lockId, ciphertext, sha256, header) {
      const key = need(lockId);
      try {
        const r = await decryptFile([key.identities[0]], ciphertext);
        const want = full(key, header);
        return r.header.lock === want.lock && r.header.id === want.id && r.header.seq === want.seq && r.header.path === want.path.normalize('NFC') && (await sha256Hex(r.data)) === sha256;
      } catch {
        return false;
      }
    },
    async rename(oldId, newId) {
      const k = keys.get(oldId);
      if (!k) return;
      keys.delete(oldId);
      keys.set(newId, k);
    },
    async lock(lockId) {
      keys.delete(lockId);
      pending.delete(lockId);
    },
    async lockAll() {
      keys.clear();
      pending.clear();
    },
    async unlocked() {
      return [...keys.keys()];
    },
  };
}
