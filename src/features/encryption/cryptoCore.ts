import {
  createLock,
  decryptFile,
  encryptFile,
  EncryptionError,
  type LockFile,
  type LockKey,
  type NamesMode,
  splitPathHeader,
  unwrapKey,
  unwrapWithRecovery,
  wrapKey,
} from './format';

/**
 * Holds unlocked lock keys and does every cryptographic operation. It runs inside the crypto
 * worker, so keys never enter the UI thread; tests call it directly.
 */
export interface CryptoApi {
  create(lockId: string, password: string, opts: { hint: string; names: NamesMode; logN?: number }): Promise<{ lockFile: LockFile; keyFile: string; recoveryKey: string }>;
  unlock(lockId: string, keyFile: string, password: string): Promise<{ names: NamesMode }>;
  unlockWithRecovery(lockId: string, lockFile: LockFile, recoveryKey: string): Promise<{ names: NamesMode }>;
  /** A new key file for an unlocked lock, wrapped with `password`. */
  rewrap(lockId: string, password: string, logN?: number): Promise<string>;
  encrypt(lockId: string, data: Uint8Array, hiddenPath?: string): Promise<Uint8Array>;
  decrypt(lockId: string, data: Uint8Array, hidden?: boolean): Promise<{ data: Uint8Array; path?: string }>;
  /** True when `ciphertext` decrypts under the lock to bytes whose SHA-256 is `sha256`. */
  verify(lockId: string, ciphertext: Uint8Array, sha256: string, hiddenPath?: string): Promise<boolean>;
  rename(oldId: string, newId: string): Promise<void>;
  lock(lockId: string): Promise<void>;
  lockAll(): Promise<void>;
  unlocked(): Promise<string[]>;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>));
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}

export function createCryptoCore(): CryptoApi {
  const keys = new Map<string, LockKey>();
  const need = (id: string) => {
    const k = keys.get(id);
    if (!k) throw new EncryptionError('wrong-key', 'This item is locked.');
    return k;
  };
  return {
    async create(lockId, password, opts) {
      const made = await createLock(password, { hint: opts.hint, names: opts.names, logN: opts.logN });
      keys.set(lockId, made.key);
      return { lockFile: made.lockFile, keyFile: made.keyFile, recoveryKey: made.recoveryKey };
    },
    async unlock(lockId, keyFile, password) {
      const key = await unwrapKey(keyFile, password);
      keys.set(lockId, key);
      return { names: key.names };
    },
    async unlockWithRecovery(lockId, lockFile, recoveryKey) {
      const key = await unwrapWithRecovery(lockFile, recoveryKey);
      keys.set(lockId, key);
      return { names: key.names };
    },
    async rewrap(lockId, password, logN) {
      return wrapKey(need(lockId), password, logN);
    },
    async encrypt(lockId, data, hiddenPath) {
      return encryptFile(need(lockId), data, hiddenPath);
    },
    async decrypt(lockId, data, hidden) {
      const plain = await decryptFile(need(lockId).identity, data);
      if (!hidden) return { data: plain };
      return splitPathHeader(plain);
    },
    async verify(lockId, ciphertext, sha256, hiddenPath) {
      try {
        const plain = await decryptFile(need(lockId).identity, ciphertext);
        if (hiddenPath === undefined) return (await sha256Hex(plain)) === sha256;
        const split = splitPathHeader(plain);
        return split.path === hiddenPath && (await sha256Hex(split.data)) === sha256;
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
    },
    async lockAll() {
      keys.clear();
    },
    async unlocked() {
      return [...keys.keys()];
    },
  };
}
