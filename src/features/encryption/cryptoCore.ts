import {
  createLock,
  decryptFile,
  encryptFile,
  normalizeRecoveryKey,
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
import { sha256Hex } from './lockFormat';

export { sha256Hex };

export interface UnlockInfo {
  uid: string;
  generation: number;
  names: NamesMode;
  /** SHA-256 of the current lock key's recipient, for the per-device pin. */
  pin: string;
  /** SHA-256 of the recovery recipient. */
  recoveryPin: string;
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
  /**
   * A new key file for an unlocked lock, wrapped with `password`. Lock keys stay the same. `current`
   * (the current password or the recovery key) is required: the result carries every lock key.
   */
  rewrap(lockId: string, password: string, logN?: number, current?: string): Promise<string>;
  /**
   * New lock and recovery keys; the old lock keys become retired. Returns what to write; the new
   * keys take effect only on `commitRotation`, after the caller wrote the key file. Needs `current`,
   * or else a password or recovery key entered for this lock in the last minute (used once).
   */
  rotate(lockId: string, password: string, logN?: number, current?: string): Promise<{ keyFile: string; recoveryWrap: string; recoveryKey: string; info: UnlockInfo }>;
  commitRotation(lockId: string): Promise<void>;
  cancelRotation(lockId: string): Promise<void>;
  /** Throws `wrong-key` unless `current` is the current password or the recovery key of the lock. */
  authorize(lockId: string, current: string): Promise<void>;
  /** True when `keyFile` opens with `password` to the lock's current (or pending) keys. */
  checkKeyFile(lockId: string, keyFile: string, password: string): Promise<boolean>;
  encrypt(lockId: string, header: HeaderInput, data: Uint8Array): Promise<Uint8Array>;
  decrypt(lockId: string, data: Uint8Array): Promise<{ header: FileHeader; data: Uint8Array; retired: boolean }>;
  readHeader(lockId: string, data: Uint8Array): Promise<{ header: FileHeader; retired: boolean }>;
  /** True when `ciphertext` decrypts under the current key to `header` and bytes whose SHA-256 is `sha256`. */
  verify(lockId: string, ciphertext: Uint8Array, sha256: string, header: HeaderInput): Promise<boolean>;
  rename(oldId: string, newId: string): Promise<void>;
  lock(lockId: string): Promise<void>;
  lockAll(): Promise<void>;
  unlocked(): Promise<string[]>;
  /** The public recipients new files of an unlocked lock are encrypted to: the lock key's and the recovery key's. */
  recipients(lockId: string): Promise<string[]>;
}

async function infoOf(key: LockKey): Promise<UnlockInfo> {
  const { identityToRecipient } = await import('age-encryption');
  const knownPins = await Promise.all(key.identities.map(async (id) => sha256Hex(await identityToRecipient(id))));
  return { uid: key.uid, generation: key.generation, names: key.names, pin: knownPins[0], recoveryPin: await sha256Hex(key.recoveryRecipient), knownPins };
}

export function createCryptoCore(): CryptoApi {
  const keys = new Map<string, LockKey>();
  const pending = new Map<string, { key: LockKey; keyFile: string }>();
  const need = (id: string) => {
    const k = keys.get(id);
    if (!k) throw new EncryptionError('wrong-key', 'This item is locked.');
    return k;
  };
  const full = (key: LockKey, h: HeaderInput): FileHeader => ({ v: 1, lock: key.uid, ...h });
  // The key file each lock was last opened or written with, to check a password against it.
  const wrapped = new Map<string, string>();
  // When a lock last received a password or recovery key; one later key change may rely on it.
  const fresh = new Map<string, number>();
  const FRESH_MS = 60_000;
  const opened = (lockId: string, key: LockKey, keyFile?: string) => {
    keys.set(lockId, key);
    if (keyFile) wrapped.set(lockId, keyFile);
    fresh.set(lockId, Date.now());
  };
  const proves = async (lockId: string, key: LockKey, current: string): Promise<boolean> => {
    if (/^AGE-SECRET-KEY-/i.test(current.replace(/\s+/g, ''))) {
      try {
        const { identityToRecipient } = await import('age-encryption');
        return (await identityToRecipient(normalizeRecoveryKey(current))) === key.recoveryRecipient;
      } catch {
        return false;
      }
    }
    const file = wrapped.get(lockId);
    if (!file) return false;
    return unwrapKey(file, current).then((k) => k.uid === key.uid && k.identities[0] === key.identities[0], () => false);
  };
  const authorize = async (lockId: string, current: string | undefined) => {
    const key = need(lockId);
    if (current === undefined) {
      const at = fresh.get(lockId);
      fresh.delete(lockId);
      if (at !== undefined && Date.now() - at < FRESH_MS) return key;
      throw new EncryptionError('wrong-key', 'Enter the current password first.');
    }
    if (!(await proves(lockId, key, current))) throw new EncryptionError('wrong-key', 'The current password is wrong.');
    return key;
  };
  return {
    async create(lockId, password, opts) {
      const made = await createLock(password, { hint: opts.hint, names: opts.names, logN: opts.logN });
      opened(lockId, made.key, made.keyFile);
      return { lockFile: made.lockFile, keyFile: made.keyFile, recoveryKey: made.recoveryKey, info: await infoOf(made.key) };
    },
    async unlock(lockId, keyFile, password) {
      const key = await unwrapKey(keyFile, password);
      opened(lockId, key, keyFile);
      return infoOf(key);
    },
    async unlockWithRecovery(lockId, lockFile, recoveryKey) {
      const key = await unwrapWithRecovery(lockFile, recoveryKey);
      opened(lockId, key);
      return infoOf(key);
    },
    async rewrap(lockId, password, logN, current) {
      if (current === undefined) throw new EncryptionError('wrong-key', 'Enter the current password first.');
      const key = await authorize(lockId, current);
      const file = await wrapKey(key, password, logN);
      wrapped.set(lockId, file);
      return file;
    },
    async rotate(lockId, password, logN, current) {
      const { key, recoveryKey } = await rotateKey(await authorize(lockId, current));
      const keyFile = await wrapKey(key, password, logN);
      const recoveryWrap = await wrapForRecovery(key);
      pending.set(lockId, { key, keyFile });
      return { keyFile, recoveryWrap, recoveryKey, info: await infoOf(key) };
    },
    async commitRotation(lockId) {
      const p = pending.get(lockId);
      if (!p) throw new Error('No key change is pending.');
      pending.delete(lockId);
      keys.set(lockId, p.key);
      wrapped.set(lockId, p.keyFile);
    },
    async cancelRotation(lockId) {
      pending.delete(lockId);
    },
    async authorize(lockId, current) {
      await authorize(lockId, current);
    },
    async checkKeyFile(lockId, keyFile, password) {
      const want = pending.get(lockId)?.key ?? need(lockId);
      return unwrapKey(keyFile, password).then((k) => k.uid === want.uid && k.identities.join() === want.identities.join() && k.recoveryRecipient === want.recoveryRecipient, () => false);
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
      for (const m of [wrapped, fresh, pending] as Map<string, unknown>[]) {
        if (!m.has(oldId)) continue;
        m.set(newId, m.get(oldId));
        m.delete(oldId);
      }
    },
    async lock(lockId) {
      keys.delete(lockId);
      pending.delete(lockId);
      wrapped.delete(lockId);
      fresh.delete(lockId);
    },
    async lockAll() {
      keys.clear();
      pending.clear();
      wrapped.clear();
      fresh.clear();
    },
    async unlocked() {
      return [...keys.keys()];
    },
    async recipients(lockId) {
      const k = need(lockId);
      return [k.recipient, k.recoveryRecipient];
    },
  };
}
